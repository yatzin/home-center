import path from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const saved = { DATABASE_URL: process.env.DATABASE_URL, AUTH_SECRET: process.env.AUTH_SECRET, AUTH_URL: process.env.AUTH_URL }
const URL_A = "https://home.example.com"
let g: typeof import("./settings-server")
let c: typeof import("./connect-server")
let prisma: typeof import("@/lib/prisma")["prisma"]

beforeAll(async () => {
  const db = path.join(await tempDir("hc-google-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  process.env.AUTH_SECRET = "test-secret"
  process.env.AUTH_URL = ""
  ;[g, c, { prisma }] = await Promise.all([import("./settings-server"), import("./connect-server"), import("@/lib/prisma")])
})
afterAll(async () => {
  await prisma.$disconnect()
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})
const address = (publicUrl: string) => prisma.mailSettings.upsert({ where: { id: "singleton" }, create: { id: "singleton", publicUrl }, update: { publicUrl } })
beforeEach(async () => {
  process.env.AUTH_SECRET = "test-secret"
  process.env.AUTH_URL = ""
  await prisma.user.deleteMany()
  await prisma.signInSettings.deleteMany()
  await address(URL_A)
})

const client = { clientId: "abc.apps.googleusercontent.com", clientSecret: "GOCSPX-hidden" }
async function setUp() {
  await g.saveGoogleClient(client)
  expect(await g.recordGoogleTest((await g.loadGoogleSettings()).fingerprint!)).toBe(true)
  expect(await g.setGoogleEnabled(true)).toEqual({ success: true })
}
const available = async () => (await g.loadGoogleSettings()).available

describe("the migration", () => {
  it("leaves an existing household's rules alone, with Google off", async () => {
    const { openDb, releaseDbHandles } = await import("@/lib/backup/snapshot")
    const { readFile } = await import("node:fs/promises")
    const { appMigrations } = await import("@/lib/backup/paths")
    const file = path.join(await tempDir("hc-google-mig-"), "old.db")
    await createMigratedDb(file, { upTo: "20261226181941_two_factor" })
    const db = openDb(file)
    await db.execute(`INSERT INTO "SignInSettings" (id, requireTwoFactor, rememberDays, updatedAt) VALUES ('singleton', 'ADMINS', 30, CURRENT_TIMESTAMP)`)
    const last = (await appMigrations()).find((m) => m.endsWith("google_sign_in"))!
    await db.executeMultiple(await readFile(path.join("prisma/migrations", last, "migration.sql"), "utf8"))
    expect((await db.execute(`SELECT requireTwoFactor, rememberDays, googleEnabled, googleClientId FROM "SignInSettings"`)).rows[0]).toMatchObject({ requireTwoFactor: "ADMINS", rememberDays: 30, googleEnabled: 0, googleClientId: null })
    db.close()
    await releaseDbHandles()
  })
})

describe("the admin's Google settings", () => {
  it("start off and unavailable", async () => {
    expect(await g.loadGoogleSettings()).toMatchObject({ enabled: false, available: false, clientId: null, hasSecret: false })
  })

  it("keep the secret unreadable in the database and out of the browser", async () => {
    await g.saveGoogleClient(client)
    expect((await prisma.signInSettings.findFirstOrThrow()).googleSecretEnc).not.toContain(client.clientSecret)
    const view = await g.googleSettingsView(URL_A)
    expect(view).toMatchObject({ clientId: client.clientId, hasSecret: true })
    expect(JSON.stringify(view)).not.toContain(client.clientSecret)
    expect(view).not.toHaveProperty("fingerprint")
  })

  it("keep the stored secret when none is typed, and trim pasted spaces", async () => {
    await g.saveGoogleClient({ clientId: ` ${client.clientId} `, clientSecret: ` ${client.clientSecret}\n` })
    await g.saveGoogleClient({ clientId: client.clientId, clientSecret: "" })
    expect(await g.loadGoogleSettings()).toMatchObject(client)
  })

  it("refuse a client ID that isn't one", async () => {
    for (const clientId of ["", "someone@gmail.com", "GOCSPX-abc", "a b.apps.googleusercontent.com"]) expect(await g.saveGoogleClient({ ...client, clientId })).toHaveProperty("error")
    expect(await g.saveGoogleClient({ ...client, clientSecret: client.clientId })).toHaveProperty("error")
  })

  it("can't be turned on before a test, and can always be turned off", async () => {
    await g.saveGoogleClient(client)
    expect(await g.setGoogleEnabled(true)).toHaveProperty("error")
    expect(await available()).toBe(false)
    await setUp()
    expect(await available()).toBe(true)
    await prisma.signInSettings.updateMany({ data: { googleSecretEnc: null } })
    expect(await g.setGoogleEnabled(false)).toEqual({ success: true })
    expect((await g.loadGoogleSettings()).enabled).toBe(false)
  })

  it("stop working when anything tested changes, and work again when it is put back", async () => {
    await setUp()
    await address("https://other.example.com")
    expect(await available()).toBe(false)
    await address(URL_A)
    expect(await available()).toBe(true)
    process.env.AUTH_URL = "http://192.168.1.5:3000"
    expect((await g.loadGoogleSettings()).blocks).toEqual(["auth-url-differs"])
    process.env.AUTH_URL = ""
    await g.saveGoogleClient({ clientId: "other.apps.googleusercontent.com" })
    expect(await available()).toBe(false)
    await g.saveGoogleClient({ clientId: client.clientId })
    expect(await available()).toBe(true)
  })

  it("block on a secret that can't be read", async () => {
    await setUp()
    process.env.AUTH_SECRET = "changed"
    expect((await g.loadGoogleSettings()).blocks).toEqual(["secret-unreadable", "not-tested"])
  })

  it("don't accept a test of settings that have since changed", async () => {
    await g.saveGoogleClient(client)
    const { fingerprint } = await g.loadGoogleSettings()
    await g.saveGoogleClient({ clientId: "other.apps.googleusercontent.com" })
    expect(await g.recordGoogleTest(fingerprint!)).toBe(false)
    expect((await g.loadGoogleSettings()).blocks).toEqual(["not-tested"])
  })

  it("leave the household's other rules alone", async () => {
    await prisma.signInSettings.create({ data: { requireTwoFactor: "ADMINS", rememberDays: 30 } })
    await setUp()
    expect(await prisma.signInSettings.findFirstOrThrow()).toMatchObject({ requireTwoFactor: "ADMINS", rememberDays: 30 })
  })
})

describe("connections", () => {
  const add = (id: string) => prisma.user.create({ data: { id, name: id, email: `${id}@x.com`, passwordHash: "h" } })
  const google = (id: string) => ({ id, email: `${id}@gmail.com` })

  it("find a person by Google ID and never by email", async () => {
    await add("a")
    expect(await c.userForGoogle("g1")).toBeNull()
    expect(await c.connectGoogle("a", { id: "g1", email: "someone@gmail.com" }, 0)).toBe("connected")
    expect(await c.connectGoogle("a", { id: "g1", email: "someone@gmail.com" }, 0)).toBe("connected")
    expect(await c.userForGoogle("g1")).toMatchObject({ id: "a", email: "a@x.com", sessionVersion: 0 })
    expect(await c.userForGoogle("a@x.com")).toBeNull()
  })

  it("allow one Google account per person and one person per Google account", async () => {
    await Promise.all([add("a"), add("b")])
    const both = await Promise.all([c.connectGoogle("a", google("g1"), 0), c.connectGoogle("b", google("g1"), 0)])
    expect(both.sort()).toEqual(["connected", "taken"])
    const owner = (await c.userForGoogle("g1"))!.id
    expect(await c.connectGoogle(owner, google("g2"), 0)).toBe("has-other")
    expect(await c.userForGoogle("g2")).toBeNull()
  })

  it("end every session when disconnected, but only when there was one", async () => {
    await add("a")
    await c.disconnectGoogle("a")
    expect(await prisma.user.findUniqueOrThrow({ where: { id: "a" } })).toMatchObject({ sessionVersion: 0 })
    await c.connectGoogle("a", google("g1"), 0)
    await c.disconnectGoogle("a")
    expect(await c.userForGoogle("g1")).toBeNull()
    expect(await prisma.user.findUniqueOrThrow({ where: { id: "a" } })).toMatchObject({ sessionVersion: 1 })
  })

  it("are refused once the password was reset, so a reset can't be outrun", async () => {
    await add("a")
    await prisma.user.update({ where: { id: "a" }, data: { sessionVersion: 1 } })
    expect(await c.connectGoogle("a", google("g1"), 0)).toBe("expired")
    expect(await c.userForGoogle("g1")).toBeNull()
    expect(await c.connectGoogle("a", google("g1"), 1)).toBe("connected")
  })

  it("go with the person, freeing the Google account", async () => {
    await Promise.all([add("a"), add("b")])
    await c.connectGoogle("a", google("g1"), 0)
    await prisma.user.delete({ where: { id: "a" } })
    expect(await c.userForGoogle("g1")).toBeNull()
    expect(await c.connectGoogle("b", google("g1"), 0)).toBe("connected")
  })

  it("end with a password reset by email, which is how someone takes an account back", async () => {
    await add("a")
    await c.connectGoogle("a", google("g1"), 0)
    const { completeDeps } = await import("@/lib/password-reset-server")
    await completeDeps.setPassword("a", "a-new-password")
    expect(await c.userForGoogle("g1")).toBeNull()
  })
})
