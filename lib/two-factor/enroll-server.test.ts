import path from "node:path"
import bcrypt from "bcryptjs"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"
import { hashRecoveryCode } from "./codes"
import { totpCode, totpStep } from "./totp"

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const mail = vi.hoisted(() => ({ ready: true, broken: false, sent: [] as { to: string; text: string }[] }))
vi.mock("@/lib/notifications/mail-config", () => ({ loadMailConfig: async () => ({ passwordUnreadable: false }), SETTINGS_ID: "singleton" }))
vi.mock("@/lib/notifications/mailer", () => ({ isMailConfigured: () => mail.ready, sendMail: async (m: { to: string; text: string }) => { if (mail.broken) throw new Error("smtp"); mail.sent.push(m) } }))

const saved = { url: process.env.DATABASE_URL, secret: process.env.AUTH_SECRET }
let e: typeof import("./enroll-server")
let s: typeof import("./state-server")
let prisma: typeof import("@/lib/prisma")["prisma"]
const PW = "right-password"
const hash = bcrypt.hashSync(PW, 4)

beforeAll(async () => {
  const db = path.join(await tempDir("hc-enroll-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  process.env.AUTH_SECRET = "test-secret"
  ;[e, s, { prisma }] = await Promise.all([import("./enroll-server"), import("./state-server"), import("@/lib/prisma")])
})
afterAll(async () => {
  await prisma.$disconnect()
  for (const [k, v] of [["DATABASE_URL", saved.url], ["AUTH_SECRET", saved.secret]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

// A fresh person per test, since wrong tries are counted per person for the whole process.
let n = 0
let id = ""
beforeEach(async () => {
  mail.ready = true
  mail.sent = []
  await prisma.user.deleteMany()
  await prisma.signInSettings.deleteMany()
  id = `user${++n}`
  await prisma.user.create({ data: { id, name: "Sam", email: `${id}@x.com`, passwordHash: hash } })
})

const codeFor = (secret: string) => totpCode(secret, totpStep(new Date()))
const mailed = () => /\b\d{6}\b/.exec(mail.sent.at(-1)!.text)![0]
const other = (code: string) => (code === "000000" ? "111111" : "000000")
async function appOn() {
  const r = await e.startApp(id, PW)
  if ("error" in r) throw new Error(r.error)
  return { secret: r.secret, done: await e.confirmApp(id, codeFor(r.secret)) }
}
async function emailOn() {
  expect(await e.startEmail(id, PW)).toEqual({ success: true })
  return e.confirmEmail(id, mailed())
}

describe("turning the app on", () => {
  it("needs the password, then a code, and gives ten recovery codes", async () => {
    expect(await e.startApp(id, "nope")).toHaveProperty("error")
    const r = await e.startApp(id, PW)
    if ("error" in r) throw new Error(r.error)
    expect(r.uri).toContain(r.secret)
    expect((await s.loadTwoFactorState(id)).app).toBe("off")
    expect(await e.confirmApp(id, other(codeFor(r.secret)))).toHaveProperty("error")
    expect((await s.loadTwoFactorState(id)).app).toBe("off")
    const done = await e.confirmApp(id, codeFor(r.secret))
    expect("recoveryCodes" in done && done.recoveryCodes).toHaveLength(10)
    expect(await s.loadTwoFactorState(id)).toEqual({ app: "on", email: false, recoveryLeft: 10 })
  })

  it("never stores the secret or the recovery codes readably", async () => {
    const { secret, done } = await appOn()
    const raw = JSON.stringify([await prisma.twoFactor.findMany(), await prisma.recoveryCode.findMany()])
    expect(raw).not.toContain(secret)
    for (const c of "recoveryCodes" in done ? done.recoveryCodes! : []) {
      expect(raw).not.toContain(c)
      expect(raw).toContain(hashRecoveryCode(c))
    }
  })

  it("keeps a working app until its replacement is confirmed", async () => {
    await appOn()
    const before = await prisma.twoFactor.findUnique({ where: { userId: id } })
    await e.startApp(id, PW)
    expect((await prisma.twoFactor.findUnique({ where: { userId: id } }))!.totpSecretEnc).toBe(before!.totpSecretEnc)
  })

  it("can't be confirmed without being started", async () => {
    expect(await e.confirmApp(id, "123456")).toHaveProperty("error")
  })
})

describe("turning email on", () => {
  it("needs the password and the emailed code", async () => {
    expect(await e.startEmail(id, "nope")).toHaveProperty("error")
    expect(mail.sent).toHaveLength(0)
    await e.startEmail(id, PW)
    expect(await e.confirmEmail(id, other(mailed()))).toHaveProperty("error")
    expect((await s.loadTwoFactorState(id)).email).toBe(false)
    expect(await e.confirmEmail(id, mailed())).toHaveProperty("recoveryCodes")
    expect((await s.loadTwoFactorState(id)).email).toBe(true)
  })

  it("isn't offered without a working mail server", async () => {
    mail.ready = false
    expect(await e.startEmail(id, PW)).toHaveProperty("error")
  })

  it("doesn't count emails that couldn't be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    mail.broken = true
    for (let i = 0; i < 8; i++) expect(await e.startEmail(id, PW)).toHaveProperty("error")
    mail.broken = false
    expect(await e.startEmail(id, PW)).toEqual({ success: true })
  })

  it("doesn't replace recovery codes when it's the second method", async () => {
    await appOn()
    const before = await prisma.recoveryCode.findMany()
    const r = await emailOn()
    expect(r).toEqual({ success: true })
    expect(await prisma.recoveryCode.findMany()).toEqual(before)
  })

  it("stops accepting an emailed code after five wrong tries or ten minutes", async () => {
    await e.startEmail(id, PW)
    for (let i = 0; i < 5; i++) await e.confirmEmail(id, other(mailed()))
    expect(await e.confirmEmail(id, mailed())).toHaveProperty("error")
    await e.startEmail(id, PW)
    await prisma.emailCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } })
    expect(await e.confirmEmail(id, mailed())).toHaveProperty("error")
  })
})

describe("turning methods off", () => {
  it("needs the password, and the last one clears everything", async () => {
    await appOn()
    await emailOn()
    await prisma.userBrowser.create({ data: { userId: id, tokenHash: "h", rememberedAt: new Date() } })
    expect(await e.disableApp(id, "nope")).toHaveProperty("error")
    expect(await e.disableApp(id, PW)).toEqual({ success: true })
    expect((await s.loadTwoFactorState(id)).recoveryLeft).toBe(10)
    expect(await e.disableEmail(id, PW)).toEqual({ success: true })
    expect(await s.loadTwoFactorState(id)).toEqual({ app: "off", email: false, recoveryLeft: 0 })
    expect((await prisma.userBrowser.findFirst())!.rememberedAt).toBeNull()
  })

  it("won't turn off the last one while the household requires it", async () => {
    await appOn()
    await prisma.signInSettings.create({ data: { requireTwoFactor: "ADMINS" } })
    await prisma.user.update({ where: { id }, data: { role: "ADMIN" } })
    expect(await e.disableApp(id, PW)).toHaveProperty("error")
    expect((await s.loadTwoFactorState(id)).app).toBe("on")
    await emailOn()
    expect(await e.disableApp(id, PW)).toEqual({ success: true })
  })
})

describe("recovery codes", () => {
  it("are replaced as a set, with the password", async () => {
    const { done } = await appOn()
    expect(await e.replaceRecoveryCodes(id, "nope")).toHaveProperty("error")
    const r = await e.replaceRecoveryCodes(id, PW)
    const fresh = "recoveryCodes" in r ? r.recoveryCodes! : []
    expect(fresh).toHaveLength(10)
    const stored = (await prisma.recoveryCode.findMany()).map((c) => c.codeHash)
    expect(stored.sort()).toEqual(fresh.map(hashRecoveryCode).sort())
    expect(stored).not.toContain(hashRecoveryCode(("recoveryCodes" in done ? done.recoveryCodes! : [])[0]))
  })

  it("can't be made without a method", async () => {
    expect(await e.replaceRecoveryCodes(id, PW)).toHaveProperty("error")
  })
})

describe("confirmPassword", () => {
  it("pauses after ten wrong tries, even for the right one", async () => {
    for (let i = 0; i < 10; i++) expect(await e.confirmPassword(id, "nope")).toBe("wrong")
    expect(await e.confirmPassword(id, PW)).toBe("paused")
  })
})

describe("changing the account email with email codes on", () => {
  const address = async () => (await prisma.user.findUnique({ where: { id } }))!.email

  it("changes it only after the code sent to the new address", async () => {
    await emailOn()
    expect(await e.startEmailChange(id, "new@x.com")).toEqual({ success: true })
    expect(mail.sent.at(-1)!.to).toBe("new@x.com")
    expect(await address()).toBe(`${id}@x.com`)
    expect(await e.confirmEmailChange(id, other(mailed()))).toHaveProperty("error")
    expect(await address()).toBe(`${id}@x.com`)
    expect(await e.confirmEmailChange(id, mailed())).toEqual({ success: true })
    expect(await address()).toBe("new@x.com")
    expect(await e.confirmEmailChange(id, mailed())).toHaveProperty("error")
  })

  it("refuses an address taken in the meantime, a late code, and when mail is down", async () => {
    await e.startEmailChange(id, "new@x.com")
    await prisma.user.create({ data: { name: "B", email: "New@x.com", passwordHash: "h" } })
    expect(await e.confirmEmailChange(id, mailed())).toHaveProperty("error")
    await e.startEmailChange(id, "late@x.com")
    await prisma.emailCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } })
    expect(await e.confirmEmailChange(id, mailed())).toHaveProperty("error")
    expect(await address()).toBe(`${id}@x.com`)
    mail.ready = false
    expect(await e.startEmailChange(id, "new2@x.com")).toHaveProperty("error")
  })
})
