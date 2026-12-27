import path from "node:path"
import bcrypt from "bcryptjs"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const h = vi.hoisted(() => ({ session: { user: { id: "", role: "USER" } }, sent: [] as string[] }))
vi.mock("@/auth", () => ({ auth: async () => h.session }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`) } }))
vi.mock("@/lib/notifications/mail-config", () => ({ loadMailConfig: async () => ({ passwordUnreadable: false }), SETTINGS_ID: "singleton" }))
vi.mock("@/lib/notifications/mailer", () => ({ isMailConfigured: () => true, sendMail: async (m: { to: string }) => void h.sent.push(m.to) }))

const saved = { url: process.env.DATABASE_URL, secret: process.env.AUTH_SECRET }
let a: typeof import("./users")
let prisma: typeof import("@/lib/prisma")["prisma"]
const PW = "right-password"
const hash = bcrypt.hashSync(PW, 4)
let n = 0
let id = ""

beforeAll(async () => {
  const db = path.join(await tempDir("hc-users-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  process.env.AUTH_SECRET = "test-secret"
  ;[a, { prisma }] = await Promise.all([import("./users"), import("@/lib/prisma")])
})
afterAll(async () => {
  await prisma.$disconnect()
  for (const [k, v] of [["DATABASE_URL", saved.url], ["AUTH_SECRET", saved.secret]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})
beforeEach(async () => {
  h.sent = []
  await prisma.user.deleteMany()
  id = `u${++n}`
  h.session = { user: { id, role: "USER" } }
  await prisma.user.create({ data: { id, name: "Sam", email: `${id}@x.com`, passwordHash: hash } })
  await prisma.userBrowser.create({ data: { userId: id, tokenHash: id, rememberedAt: new Date() } })
})
const user = () => prisma.user.findUniqueOrThrow({ where: { id } })
const remembered = async () => (await prisma.userBrowser.findFirstOrThrow({ where: { userId: id } })).rememberedAt !== null

describe("password checks for someone already signed in", () => {
  it("pause after ten wrong tries, shared by every screen that asks", async () => {
    for (let i = 0; i < 5; i++) expect(await a.changeOwnPassword({ current: "nope", next: "abcdefg", confirm: "x" })).toMatchObject({ field: "current" })
    for (let i = 0; i < 5; i++) expect(await a.updateSelf({ name: "Sam", email: "new@x.com", currentPassword: "nope" })).toHaveProperty("error.currentPassword")
    // The right password, with a mismatch that would otherwise confirm it.
    expect(await a.changeOwnPassword({ current: PW, next: "abcdefg", confirm: "x" })).toMatchObject({ field: "current", error: expect.stringContaining("15 minutes") })
    expect(await a.updateSelf({ name: "Sam", email: "new@x.com", currentPassword: PW })).toMatchObject({ error: { currentPassword: [expect.stringContaining("15 minutes")] } })
    expect((await user()).email).toBe(`${id}@x.com`)
  })
})

describe("passwords and remembered computers", () => {
  it("changing your own forgets them", async () => {
    expect(await a.changeOwnPassword({ current: PW, next: "another-one", confirm: "another-one" })).toEqual({ success: true })
    expect(await remembered()).toBe(false)
  })

  it("an admin's password reset forgets them", async () => {
    h.session = { user: { id: "admin", role: "ADMIN" } }
    expect(await a.resetUserPassword(id)).toHaveProperty("tempPassword")
    expect(await remembered()).toBe(false)
  })
})

describe("changing your own email", () => {
  it("is immediate without email codes, and waits for a code with them", async () => {
    expect(await a.updateSelf({ name: "Sam", email: "one@x.com", currentPassword: PW })).toEqual({ success: true, confirmEmail: false })
    expect((await user()).email).toBe("one@x.com")
    await prisma.twoFactor.create({ data: { userId: id, emailEnabled: true } })
    expect(await a.updateSelf({ name: "Sammy", email: "two@x.com", currentPassword: PW })).toEqual({ success: true, confirmEmail: true })
    expect(await user()).toMatchObject({ name: "Sammy", email: "one@x.com" })
    expect(h.sent).toEqual(["two@x.com"])
  })
})

describe("resetting someone's two-factor", () => {
  it("is for admins, clears everything, and leaves the password", async () => {
    await prisma.twoFactor.create({ data: { userId: id, emailEnabled: true } })
    await prisma.recoveryCode.create({ data: { userId: id, codeHash: "h" } })
    await expect(a.resetUserTwoFactor(id)).rejects.toThrow("redirect")
    h.session = { user: { id: "admin", role: "ADMIN" } }
    expect(await a.resetUserTwoFactor(id)).toEqual({ success: true })
    expect([await prisma.twoFactor.count(), await prisma.recoveryCode.count(), await remembered()]).toEqual([0, 0, false])
    expect((await user()).passwordHash).toBe(hash)
  })
})

describe("passwords and a connected Google account", () => {
  const connected = async () => (await prisma.googleConnection.count({ where: { userId: id } })) === 1
  beforeEach(() => prisma.googleConnection.create({ data: { userId: id, googleId: id, email: "g@gmail.com" } }))

  it("changing your own keeps it", async () => {
    expect(await a.changeOwnPassword({ current: PW, next: "another-one", confirm: "another-one" })).toEqual({ success: true })
    expect(await connected()).toBe(true)
  })

  it("an admin's password reset disconnects it", async () => {
    h.session = { user: { id: "admin", role: "ADMIN" } }
    await a.resetUserPassword(id)
    expect(await connected()).toBe(false)
  })
})
