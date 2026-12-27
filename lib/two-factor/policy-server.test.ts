import path from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })
const mail = vi.hoisted(() => ({ ready: true }))
vi.mock("@/lib/password-reset-server", () => ({ passwordResetAvailable: async () => mail.ready }))

const saved = { url: process.env.DATABASE_URL, secret: process.env.AUTH_SECRET }
let p: typeof import("./policy-server")
let s: typeof import("./state-server")
let prisma: typeof import("@/lib/prisma")["prisma"]
let encrypt: typeof import("@/lib/secret-box")["encrypt"]
beforeAll(async () => {
  const db = path.join(await tempDir("hc-policy-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  process.env.AUTH_SECRET = "test-secret"
  ;[p, s, { prisma }, { encrypt }] = await Promise.all([import("./policy-server"), import("./state-server"), import("@/lib/prisma"), import("@/lib/secret-box")])
})
afterAll(async () => {
  await prisma.$disconnect()
  for (const [k, v] of [["DATABASE_URL", saved.url], ["AUTH_SECRET", saved.secret]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})
beforeEach(async () => {
  mail.ready = true
  await prisma.user.deleteMany()
  await prisma.signInSettings.deleteMany()
  await prisma.user.create({ data: { id: "a", name: "A", email: "a@x.com", passwordHash: "h", role: "ADMIN" } })
})

describe("household sign-in rules", () => {
  it("start with nothing required and 90 days", async () => {
    expect(await s.loadSignInSettings()).toEqual({ requireTwoFactor: "NOBODY", rememberDays: 90 })
  })

  it("save valid choices and refuse others", async () => {
    expect(await p.saveSignInPolicy("a", { requireTwoFactor: "NOBODY", rememberDays: "45" })).toEqual({ success: true })
    expect(await s.loadSignInSettings()).toEqual({ requireTwoFactor: "NOBODY", rememberDays: 45 })
    expect(await p.saveSignInPolicy("a", { requireTwoFactor: "NOBODY", rememberDays: 401 })).toHaveProperty("error")
    expect(await p.saveSignInPolicy("a", { requireTwoFactor: "SOME", rememberDays: 30 })).toHaveProperty("error")
    expect((await s.loadSignInSettings()).rememberDays).toBe(45)
  })

  it("can't require two-factor until the admin's own works", async () => {
    const require = () => p.saveSignInPolicy("a", { requireTwoFactor: "EVERYONE", rememberDays: 90 })
    expect(await require()).toHaveProperty("error")
    await prisma.twoFactor.create({ data: { userId: "a", totpSecretEnc: "v1:bad:bad:bad" } })
    expect(await require()).toHaveProperty("error")
    await prisma.twoFactor.update({ where: { userId: "a" }, data: { totpSecretEnc: null, emailEnabled: true } })
    mail.ready = false
    expect(await require()).toHaveProperty("error")
    mail.ready = true
    expect(await require()).toEqual({ success: true })
    await prisma.signInSettings.deleteMany()
    mail.ready = false
    await prisma.twoFactor.update({ where: { userId: "a" }, data: { totpSecretEnc: encrypt("S"), emailEnabled: false } })
    expect(await require()).toEqual({ success: true })
  })

  it("still lets other choices be saved, or the rule relaxed, if the admin's own stops working", async () => {
    await prisma.signInSettings.create({ data: { requireTwoFactor: "EVERYONE" } })
    expect(await p.saveSignInPolicy("a", { requireTwoFactor: "EVERYONE", rememberDays: 30 })).toEqual({ success: true })
    expect(await p.saveSignInPolicy("a", { requireTwoFactor: "NOBODY", rememberDays: 30 })).toEqual({ success: true })
  })
})
