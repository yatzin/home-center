import path from "node:path"
import bcrypt from "bcryptjs"
import { NextRequest } from "next/server"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"
import { totpCode, totpStep } from "@/lib/two-factor/totp"

// Posts straight to the real Auth.js handlers in auth.ts, as someone skipping our pages would.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const jar = vi.hoisted(() => new Map<string, string>())
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (k: string, v: string) => void jar.set(k, v),
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined),
    delete: (k: string) => void jar.delete(k),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => new Headers(),
}))

const saved = { url: process.env.DATABASE_URL, secret: process.env.AUTH_SECRET, trust: process.env.AUTH_TRUST_HOST }
let A: typeof import("@/auth")
let prisma: typeof import("@/lib/prisma")["prisma"]
const SECRET = "JBSWY3DPEHPK3PXP"
const PW = "right-password"

beforeAll(async () => {
  const db = path.join(await tempDir("hc-auth-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  process.env.AUTH_SECRET = "test-secret"
  process.env.AUTH_TRUST_HOST = "1"
  ;[A, { prisma }] = await Promise.all([import("@/auth"), import("@/lib/prisma")])
  vi.spyOn(console, "error").mockImplementation(() => {}) // Auth.js logs every refusal
})
afterAll(async () => {
  await prisma.$disconnect()
  for (const [k, v] of [["DATABASE_URL", saved.url], ["AUTH_SECRET", saved.secret], ["AUTH_TRUST_HOST", saved.trust]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})
beforeEach(async () => {
  jar.clear()
  await prisma.user.deleteMany()
  await prisma.signInSettings.deleteMany()
  await prisma.user.create({ data: { id: "a", name: "A", email: "a@x.com", passwordHash: bcrypt.hashSync(PW, 4) } })
})

const BASE = "http://localhost:3000/api/auth"
const pairs = (r: Response) => r.headers.getSetCookie().map((c) => c.split(";")[0])
async function post(provider: string, body: Record<string, string>) {
  const csrf = await A.handlers.GET(new NextRequest(`${BASE}/csrf`))
  const { csrfToken } = await csrf.json()
  const cookie = [...pairs(csrf), ...[...jar].map(([k, v]) => `${k}=${v}`)].join("; ")
  const r = await A.handlers.POST(new NextRequest(`${BASE}/callback/${provider}`, {
    method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrfToken, ...body }),
  }))
  return pairs(r).find((c) => /session-token=[^;]{10}/.test(c)) ?? null
}
const password = () => post("credentials", { email: "a@x.com", password: PW })
async function turnOn() {
  const { encrypt } = await import("@/lib/secret-box")
  await prisma.twoFactor.create({ data: { userId: "a", totpSecretEnc: encrypt(SECRET) } })
}
async function session(cookie: string) {
  const r = await A.handlers.GET(new NextRequest(`${BASE}/session`, { headers: { cookie } }))
  return (await r.json())?.user
}

describe("posting straight to the sign-in handlers", () => {
  it("gives a session for a password alone while two-factor is off", async () => {
    const cookie = await password()
    expect(cookie).not.toBeNull()
    expect(await session(cookie!)).toMatchObject({ id: "a", mustSetUpTwoFactor: false })
  })

  it("gives none for a password alone once it is on", async () => {
    await turnOn()
    expect(await password()).toBeNull()
    expect(await post("two-factor", { email: "a@x.com", password: PW, method: "app", code: "not-it" })).toBeNull()
  })

  it("gives none for a code without the password first", async () => {
    await turnOn()
    expect(await post("two-factor", { method: "app", code: totpCode(SECRET, totpStep(new Date())) })).toBeNull()
  })

  it("gives one for both, and skips the code only where it was remembered", async () => {
    await turnOn()
    await password()
    expect(await post("two-factor", { method: "app", code: totpCode(SECRET, totpStep(new Date())), remember: "on" })).not.toBeNull()
    expect(await password()).not.toBeNull()
    jar.clear()
    expect(await password()).toBeNull()
  })

  it("marks a covered person without a method as having to set it up, sessions already open included", async () => {
    const cookie = (await password())!
    await prisma.signInSettings.create({ data: { requireTwoFactor: "EVERYONE" } })
    expect(await session(cookie)).toMatchObject({ mustSetUpTwoFactor: true })
    await turnOn()
    expect(await session(cookie)).toMatchObject({ mustSetUpTwoFactor: false })
  })
})
