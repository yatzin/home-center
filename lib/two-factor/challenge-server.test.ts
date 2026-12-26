import path from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"
import type { ChallengeDeps } from "./challenge"

// Runs against a real scratch database: what matters here is that one code and one
// ticket can each be claimed exactly once, which a mock would only pretend.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const mail = vi.hoisted(() => ({ ready: true, fail: false, sent: [] as { to: string; subject: string; text: string }[] }))
vi.mock("@/lib/notifications/mail-config", () => ({ loadMailConfig: async () => ({ passwordUnreadable: false }), SETTINGS_ID: "singleton" }))
vi.mock("@/lib/notifications/mailer", () => ({
  isMailConfigured: () => mail.ready,
  sendMail: async (m: { to: string; subject: string; text: string }) => {
    if (mail.fail) throw new Error("smtp down")
    mail.sent.push(m)
  },
}))

const saved = { url: process.env.DATABASE_URL, secret: process.env.AUTH_SECRET }
let m: typeof import("./challenge") & typeof import("./challenge-server") & { prisma: typeof import("@/lib/prisma")["prisma"] }
let box: typeof import("@/lib/secret-box")
let totp: typeof import("./totp")
let codes: typeof import("./codes")
let deps: ChallengeDeps
let secret: string

beforeAll(async () => {
  const db = path.join(await tempDir("hc-2fa-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  process.env.AUTH_SECRET = "test-secret"
  const [a, b, c] = await Promise.all([import("./challenge"), import("./challenge-server"), import("@/lib/prisma")])
  m = { ...a, ...b, prisma: c.prisma }
  box = await import("@/lib/secret-box")
  totp = await import("./totp")
  codes = await import("./codes")
})
afterAll(async () => {
  await m.prisma.$disconnect()
  for (const [k, v] of [["DATABASE_URL", saved.url], ["AUTH_SECRET", saved.secret]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

let now = new Date("2026-12-26T12:00:00Z")
const later = (ms: number) => { now = new Date(now.getTime() + ms) }
const MIN = 60_000

beforeEach(async () => {
  mail.ready = true
  mail.fail = false
  mail.sent = []
  now = new Date("2026-12-26T12:00:00Z")
  await m.prisma.user.deleteMany()
  for (const id of ["u1", "u2"]) await m.prisma.user.create({ data: { id, name: id, email: `${id}@x.com`, passwordHash: "h", sessionVersion: 3 } })
  secret = totp.newTotpSecret()
  deps = m.challengeDeps({ now: () => now, ...m.newChallengeThrottles(() => now.getTime()) })
})

const enable = (userId: string, o: { app?: boolean; email?: boolean }) =>
  m.prisma.twoFactor.create({ data: { userId, totpSecretEnc: o.app ? box.encrypt(secret) : null, emailEnabled: !!o.email } })
async function ticketFor(userId = "u1") {
  const r = await m.afterPassword({ id: userId, sessionVersion: 3 }, false, deps)
  if (r.status !== "code") throw new Error("expected a ticket")
  return r.ticket
}
const appCode = (offset = 0) => totp.totpCode(secret, totp.totpStep(now) + offset)
/** Six digits no nearby step produces. */
const wrong = () => {
  const real = [-2, -1, 0, 1, 2].map(appCode)
  return ["000000", "111111", "222222", "333333", "444444", "555555"].find((c) => !real.includes(c))!
}
const byApp = (ticket: string | null, code: unknown = appCode()) => m.checkCode({ ticket, method: "app", code }, deps)
const lastMailed = () => /\b\d{6}\b/.exec(mail.sent.at(-1)!.text)![0]

describe("afterPassword", () => {
  it("signs straight in when nothing is set up", async () => {
    expect(await m.afterPassword({ id: "u1", sessionVersion: 3 }, false, deps)).toEqual({ status: "signed-in" })
    await m.prisma.twoFactor.create({ data: { userId: "u1", pendingTotpEnc: box.encrypt(secret) } })
    expect(await m.afterPassword({ id: "u1", sessionVersion: 3 }, false, deps)).toEqual({ status: "signed-in" })
    expect(await m.prisma.signInTicket.count()).toBe(0)
  })

  it("asks for a code with either method, unless the computer is remembered", async () => {
    await enable("u1", { email: true })
    expect((await m.afterPassword({ id: "u1", sessionVersion: 3 }, false, deps)).status).toBe("code")
    expect((await m.afterPassword({ id: "u1", sessionVersion: 3 }, true, deps)).status).toBe("signed-in")
  })

  it("still asks when the app's secret can't be read", async () => {
    await m.prisma.twoFactor.create({ data: { userId: "u1", totpSecretEnc: "v1:bad:bad:bad" } })
    const r = await m.afterPassword({ id: "u1", sessionVersion: 3 }, false, deps)
    expect(r.status).toBe("code")
    expect(await byApp(r.status === "code" ? r.ticket : null)).toEqual({ status: "unavailable" })
  })
})

describe("checkCode", () => {
  it("signs in with an app code, once per code and per ticket", async () => {
    await enable("u1", { app: true })
    const t = await ticketFor()
    const code = appCode()
    expect(await byApp(t, code)).toMatchObject({ status: "ok", user: { id: "u1", email: "u1@x.com", role: "USER", sessionVersion: 3 } })
    expect(await byApp(t, code)).toEqual({ status: "expired" })
    expect((await byApp(await ticketFor(), code)).status).toBe("wrong")
    later(30_000)
    expect((await byApp(await ticketFor())).status).toBe("ok")
  })

  it("signs in with a recovery code, once", async () => {
    await enable("u1", { app: true })
    const [code] = codes.newRecoveryCodes()
    await m.prisma.recoveryCode.create({ data: { userId: "u1", codeHash: codes.hashRecoveryCode(code) } })
    const use = async () => m.checkCode({ ticket: await ticketFor(), method: "recovery", code: code.toLowerCase() }, deps)
    expect((await use()).status).toBe("ok")
    expect((await use()).status).toBe("wrong")
  })

  it("doesn't accept someone else's recovery code", async () => {
    await enable("u1", { app: true })
    const [code] = codes.newRecoveryCodes()
    await m.prisma.recoveryCode.create({ data: { userId: "u2", codeHash: codes.hashRecoveryCode(code) } })
    expect((await m.checkCode({ ticket: await ticketFor(), method: "recovery", code }, deps)).status).toBe("wrong")
  })

  it("signs in with an emailed code, for ten minutes and only on the ticket it was sent for", async () => {
    await enable("u1", { email: true })
    const t = await ticketFor()
    expect(await m.sendSignInCode(t, deps)).toBe("sent")
    expect(mail.sent[0]).toMatchObject({ to: "u1@x.com" })
    expect(mail.sent[0].subject).not.toMatch(/\d{6}/)
    const other = await ticketFor()
    expect((await m.checkCode({ ticket: other, method: "email", code: lastMailed() }, deps)).status).toBe("wrong")
    expect((await m.checkCode({ ticket: t, method: "email", code: lastMailed() }, deps)).status).toBe("ok")
  })

  it("lets exactly one of two identical requests through", async () => {
    await enable("u1", { app: true })
    const t = await ticketFor()
    const code = appCode()
    const same = await Promise.all([byApp(t, code), byApp(t, code)])
    expect(same.filter((r) => r.status === "ok")).toHaveLength(1)
    later(30_000)
    const [a, b] = [await ticketFor(), await ticketFor()]
    const two = await Promise.all([byApp(a), byApp(b)])
    expect(two.filter((r) => r.status === "ok")).toHaveLength(1)
  })

  it("ends the ticket at the fifth wrong try", async () => {
    await enable("u1", { app: true })
    const t = await ticketFor()
    for (const left of [4, 3, 2, 1]) expect(await byApp(t, wrong())).toEqual({ status: "wrong", left })
    expect(await byApp(t, wrong())).toEqual({ status: "expired" })
    expect(await byApp(t)).toEqual({ status: "expired" })
  })

  it("checks at most five of many wrong tries sent at once", async () => {
    await enable("u1", { app: true })
    const t = await ticketFor()
    const all = await Promise.all(Array.from({ length: 20 }, () => byApp(t, wrong())))
    expect(all.filter((r) => r.status === "wrong")).toHaveLength(4)
    expect((await byApp(t)).status).not.toBe("ok")
  })

  it("never looks at more than five of many tries sent at once", async () => {
    await enable("u1", { app: true })
    const complete = vi.fn(deps.complete)
    const t = await ticketFor()
    await Promise.all(Array.from({ length: 9 }, () => m.checkCode({ ticket: t, method: "recovery", code: "AAAA-AAAA-AAAA-AAAA" }, { ...deps, complete })))
    expect(complete).toHaveBeenCalledTimes(5)
  })

  it("pauses one person after ten wrong tries across tickets", async () => {
    await enable("u1", { app: true })
    await enable("u2", { app: true })
    for (let n = 0; n < 2; n++) {
      const t = await ticketFor()
      for (let i = 0; i < 5; i++) await byApp(t, wrong())
    }
    expect(await byApp(await ticketFor())).toEqual({ status: "paused" })
    expect((await byApp(await ticketFor("u2"))).status).toBe("ok")
    later(15 * MIN + 1)
    expect((await byApp(await ticketFor())).status).toBe("ok")
  })

  it("refuses a ticket that is missing, old, or from before a password change", async () => {
    await enable("u1", { app: true })
    expect(await byApp(null)).toEqual({ status: "expired" })
    expect(await byApp("nonsense")).toEqual({ status: "expired" })
    const old = await ticketFor()
    later(10 * MIN + 1)
    expect(await byApp(old)).toEqual({ status: "expired" })
    const changed = await ticketFor()
    await m.prisma.user.update({ where: { id: "u1" }, data: { sessionVersion: 4 } })
    expect(await byApp(changed)).toEqual({ status: "expired" })
    await m.prisma.user.delete({ where: { id: "u1" } })
    expect(await byApp(changed)).toEqual({ status: "expired" })
  })

  it("doesn't cost a try to pick a method that isn't on", async () => {
    await enable("u1", { app: true })
    const t = await ticketFor()
    expect(await m.checkCode({ ticket: t, method: "email", code: "123456" }, deps)).toEqual({ status: "unavailable" })
    expect(await byApp(t, wrong())).toEqual({ status: "wrong", left: 4 })
  })

  it("clears out expired tickets when a new one is made", async () => {
    await enable("u1", { app: true })
    await ticketFor()
    later(11 * MIN)
    await ticketFor()
    expect(await m.prisma.signInTicket.count()).toBe(1)
  })
})

describe("sendSignInCode", () => {
  it("replaces the earlier code", async () => {
    await enable("u1", { email: true })
    const t = await ticketFor()
    await m.sendSignInCode(t, deps)
    const first = lastMailed()
    let second = first
    while (second === first) { await m.sendSignInCode(t, deps); second = lastMailed() }
    expect((await m.checkCode({ ticket: t, method: "email", code: first }, deps)).status).toBe("wrong")
    expect((await m.checkCode({ ticket: t, method: "email", code: second }, deps)).status).toBe("ok")
  })

  it("sends at most five an hour to one person", async () => {
    await enable("u1", { email: true })
    for (let i = 0; i < 5; i++) expect(await m.sendSignInCode(await ticketFor(), deps)).toBe("sent")
    expect(await m.sendSignInCode(await ticketFor(), deps)).toBe("limited")
    expect(mail.sent).toHaveLength(5)
  })

  it("doesn't count emails that couldn't be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await enable("u1", { email: true })
    const t = await ticketFor()
    mail.fail = true
    for (let i = 0; i < 8; i++) expect(await m.sendSignInCode(t, deps)).toBe("unavailable")
    mail.fail = false
    expect(await m.sendSignInCode(t, deps)).toBe("sent")
  })

  it("stores nothing when mail isn't set up or fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    await enable("u1", { email: true })
    const t = await ticketFor()
    mail.fail = true
    expect(await m.sendSignInCode(t, deps)).toBe("unavailable")
    mail.fail = false
    mail.ready = false
    expect(await m.sendSignInCode(t, deps)).toBe("unavailable")
    expect((await m.prisma.signInTicket.findFirst())?.emailCodeHash).toBeNull()
  })

  it("only emails people who turned email on, on a live ticket", async () => {
    await enable("u1", { app: true })
    expect(await m.sendSignInCode(await ticketFor(), deps)).toBe("unavailable")
    expect(await m.sendSignInCode("nonsense", deps)).toBe("expired")
    expect(mail.sent).toHaveLength(0)
  })
})
