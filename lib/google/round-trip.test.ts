import path from "node:path"
import bcrypt from "bcryptjs"
import { exportJWK, generateKeyPair, SignJWT } from "jose"
import { NextRequest } from "next/server"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createMigratedDb, tempDir } from "@/lib/backup/test-support"
import { totpCode, totpStep } from "@/lib/two-factor/totp"
import { INTENT_COOKIE } from "./intent"

// The whole trip through the real Auth.js handlers. Only Google is a stand-in.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const ORIGIN = "https://home.example.com"
const jar = vi.hoisted(() => new Map<string, string>())
const cookieHeader = vi.hoisted(() => () => [...jar].map(([k, v]) => `${k}=${v}`).join("; "))
const at = vi.hoisted(() => ({ host: "home.example.com", proto: "https" }))
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (k: string, v: string) => void jar.set(k, v),
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined),
    delete: (k: string) => void jar.delete(k),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  }),
  headers: async () => new Headers({ host: at.host, "x-forwarded-proto": at.proto, cookie: cookieHeader() }),
}))

const saved = { DATABASE_URL: process.env.DATABASE_URL, AUTH_SECRET: process.env.AUTH_SECRET, AUTH_TRUST_HOST: process.env.AUTH_TRUST_HOST, AUTH_URL: process.env.AUTH_URL }
const PW = "right-password"
const SESSION = "__Secure-authjs.session-token"
const CLIENT = { clientId: "abc.apps.googleusercontent.com", clientSecret: "GOCSPX-hidden" }
let A: typeof import("@/auth")
let G: typeof import("./auth")
let S: typeof import("./settings-server")
let C: typeof import("./connect-server")
let route: typeof import("@/app/api/auth/[...nextauth]/route")
let prisma: typeof import("@/lib/prisma")["prisma"]
let keys: Awaited<ReturnType<typeof generateKeyPair>>
const logged: string[] = []

/** What Google says about the person, and how its token address behaves. */
const google = { sub: "g1", email: "sam@gmail.com", token: "ok" as "ok" | "bad-client" | "down", calls: 0, form: "", during: async () => {} }

async function fakeGoogle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input)
  google.calls++
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  if (url.includes("openid-configuration")) {
    if (google.token === "down") throw new TypeError("fetch failed")
    return json({
      issuer: "https://accounts.google.com", authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth", token_endpoint: "https://oauth2.googleapis.com/token",
      userinfo_endpoint: "https://openidconnect.googleapis.com/v1/userinfo", jwks_uri: "https://www.googleapis.com/oauth2/v3/certs", code_challenge_methods_supported: ["S256"],
    })
  }
  if (url === "https://oauth2.googleapis.com/token") {
    google.form = String(init?.body)
    await google.during()
    if (google.token === "bad-client") return json({ error: "invalid_client", error_description: "The provided client secret is invalid." }, 401)
    const id_token = await new SignJWT({ email: google.email, email_verified: true, name: "Name At Google" })
      .setProtectedHeader({ alg: "RS256", kid: "k" }).setIssuer("https://accounts.google.com").setAudience(CLIENT.clientId).setSubject(google.sub).setIssuedAt().setExpirationTime("1h").sign(keys.privateKey)
    return json({ access_token: "ACCESS-TOKEN", token_type: "Bearer", expires_in: 3600, scope: "openid email profile", id_token })
  }
  if (url === "https://www.googleapis.com/oauth2/v3/certs") return json({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "k", alg: "RS256" }] })
  throw new Error(`unexpected request to ${url}`)
}

beforeAll(async () => {
  const db = path.join(await tempDir("hc-google-trip-"), "test.db")
  await createMigratedDb(db)
  process.env.DATABASE_URL = "file:" + db.replace(/\\/g, "/")
  process.env.AUTH_SECRET = "test-secret"
  process.env.AUTH_TRUST_HOST = "1"
  process.env.AUTH_URL = ""
  keys = await generateKeyPair("RS256")
  ;[A, G, S, C, route, { prisma }] = await Promise.all([import("@/auth"), import("./auth"), import("./settings-server"), import("./connect-server"), import("@/app/api/auth/[...nextauth]/route"), import("@/lib/prisma")])
  vi.stubGlobal("fetch", fakeGoogle)
  for (const level of ["error", "warn", "log"] as const) vi.spyOn(console, level).mockImplementation((...a) => void logged.push(a.map(String).join(" ")))
})
afterAll(async () => {
  await prisma.$disconnect()
  vi.unstubAllGlobals()
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})
beforeEach(async () => {
  vi.useRealTimers()
  jar.clear()
  logged.length = 0
  Object.assign(at, { host: "home.example.com", proto: "https" })
  Object.assign(google, { sub: "g1", email: "sam@gmail.com", token: "ok", calls: 0, form: "", during: async () => {} })
  await prisma.user.deleteMany()
  await prisma.signInSettings.deleteMany()
  await prisma.mailSettings.deleteMany()
  await prisma.mailSettings.create({ data: { id: "singleton", publicUrl: ORIGIN } })
  const passwordHash = bcrypt.hashSync(PW, 4)
  await prisma.user.create({ data: { id: "admin", name: "Admin", email: "admin@x.com", role: "ADMIN", passwordHash } })
  await prisma.user.create({ data: { id: "sam", name: "Sam", email: "sam@x.com", passwordHash } })
  await S.saveGoogleClient(CLIENT)
})

const turnOn = async () => {
  await S.recordGoogleTest((await S.loadGoogleSettings()).fingerprint!)
  expect(await S.setGoogleEnabled(true)).toEqual({ success: true })
}
const connected = (userId: string, sub = "g1") => C.connectGoogle(userId, { id: sub, email: "sam@gmail.com" }, 0)
const signIn = async (who: string) => void (await A.signIn("credentials", { email: `${who}@x.com`, password: PW, redirect: false }))
const me = async () => (await A.authWithPendingSteps())?.user ?? null

type Want = Parameters<typeof G.startGoogle>[0]
async function start(want: Want) {
  const r = await G.startGoogle(want)
  if (!("url" in r)) throw new Error(`did not start: ${r.problem}`)
  return new URL(r.url)
}
/** Comes back from Google in this browser. Returns where the person ends up. */
async function comeBack(query: Record<string, string>) {
  const url = `http://0.0.0.0:3000/api/auth/callback/google?${new URLSearchParams(query)}`
  const r = await route.GET(new NextRequest(url, { headers: { cookie: cookieHeader(), host: at.host, "x-forwarded-proto": "https" } }))
  for (const c of r.headers.getSetCookie()) {
    const [pair, ...attrs] = c.split(";")
    const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]
    if (!value || attrs.some((a) => /max-age=0/i.test(a))) jar.delete(name)
    else jar.set(name, value)
  }
  return r.headers.get("location")
}
const state = (u: URL) => u.searchParams.get("state")!
const trip = async (want: Want) => comeBack({ code: "CODE", state: state(await start(want)) })
const tested = async () => !(await S.loadGoogleSettings()).blocks.includes("not-tested")
const settingsWith = (r: string) => `/settings?tab=sign-in&google=${r}`

describe("leaving for Google", () => {
  it("asks for the basics only and gives the address shown in Settings", async () => {
    await turnOn()
    const url = await start({ purpose: "sign-in" })
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth")
    expect(url.searchParams.get("scope")!.split(" ").sort()).toEqual(["email", "openid", "profile"])
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`)
    expect(url.searchParams.get("client_id")).toBe(CLIENT.clientId)
    expect(url.searchParams.get("prompt")).toBe("select_account") // so a shared computer doesn't pick for you
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.href).not.toContain(CLIENT.clientSecret)
  })

  it("doesn't start while off, untested, or at another address", async () => {
    expect(await G.startGoogle({ purpose: "sign-in" })).toEqual({ problem: "unavailable" })
    expect(await G.startGoogle({ purpose: "connect", userId: "sam" })).toEqual({ problem: "unavailable" })
    await turnOn()
    Object.assign(at, { host: "192.168.1.5:3000", proto: "http" })
    for (const want of [{ purpose: "sign-in" }, { purpose: "test", userId: "admin" }] as const) expect(await G.startGoogle(want)).toEqual({ problem: "unavailable" })
    expect(google.calls).toBe(0)
  })

  // nginx and the proxies built on it answer 502 when a reply's headers pass 4096 bytes by default.
  it("keeps its cookies small enough for a reverse proxy", async () => {
    const name = "Alexandria Montgomery-Featherstonehaugh"
    await prisma.user.update({ where: { id: "admin" }, data: { id: "cmj0a1b2c3d4e5f6g7h8i9j0k", name, email: "admin@x.com" } })
    await signIn("admin")
    await start({ purpose: "test", userId: "cmj0a1b2c3d4e5f6g7h8i9j0k" })
    expect([...jar.keys()].sort()).toEqual(expect.arrayContaining([INTENT_COOKIE, SESSION, "__Secure-authjs.pkce.code_verifier", "__Secure-authjs.state"]))
    // Each as "Set-Cookie: name=value" and its attributes; about 850 bytes of other headers go with them.
    const bytes = [...jar].filter(([k]) => /session|pkce|state|hc_google/.test(k)).reduce((n, [k, v]) => n + k.length + v.length + 100, 0)
    expect(bytes).toBeLessThan(3000)
  })

  it("says so when Google can't be reached", async () => {
    google.token = "down"
    expect(await G.startGoogle({ purpose: "test", userId: "admin" })).toEqual({ problem: "unreachable" })
  })
})

describe("signing in", () => {
  it("lets a connected person in as themselves, skipping the code", async () => {
    await turnOn()
    await connected("sam")
    await prisma.twoFactor.create({ data: { userId: "sam", emailEnabled: true } })
    expect(await trip({ purpose: "sign-in" })).toBe("/")
    expect(await me()).toMatchObject({ id: "sam", role: "USER", name: "Sam", email: "sam@x.com" })
    expect(google.form).toContain(encodeURIComponent(`${ORIGIN}/api/auth/callback/google`))
    expect(await prisma.userBrowser.count({ where: { userId: "sam" } })).toBe(1)
  })

  it("still asks for a forced password change and a required second step", async () => {
    await turnOn()
    await connected("sam")
    await prisma.user.update({ where: { id: "sam" }, data: { mustResetPassword: true } })
    await prisma.signInSettings.updateMany({ data: { requireTwoFactor: "EVERYONE" } })
    await trip({ purpose: "sign-in" })
    expect(await me()).toMatchObject({ mustResetPassword: true, mustSetUpTwoFactor: true })
    expect(await A.auth()).toBeNull()
  })

  it("refuses an account nobody connected, even with a matching email", async () => {
    await turnOn()
    google.email = "sam@x.com"
    expect(await trip({ purpose: "sign-in" })).toBe("/login?google=not-connected")
    expect(await me()).toBeNull()
    expect(await prisma.user.count()).toBe(2)
  })

  it("refuses one whose person was deleted", async () => {
    await turnOn()
    await connected("sam")
    await prisma.user.delete({ where: { id: "sam" } })
    expect(await trip({ purpose: "sign-in" })).toBe("/login?google=not-connected")
    expect(await me()).toBeNull()
  })

  it("refuses when it is turned off or changed on the way", async () => {
    await turnOn()
    await connected("sam")
    const back = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    await S.setGoogleEnabled(false)
    expect(await comeBack(back)).toBe("/login?google=unavailable")
    await S.setGoogleEnabled(true)
    const again = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    await prisma.mailSettings.updateMany({ data: { publicUrl: "https://moved.example.com" } })
    expect(await comeBack(again)).toBe("/login?google=unavailable")
    expect(await me()).toBeNull()
  })

  it("refuses when it is turned off while Google is answering", async () => {
    await turnOn()
    await connected("sam")
    google.during = async () => void (await S.setGoogleEnabled(false))
    expect(await trip({ purpose: "sign-in" })).toBe("/login?google=unavailable")
    expect(await me()).toBeNull()
  })

  it("works behind a proxy that hides HTTPS when AUTH_URL is set", async () => {
    process.env.AUTH_URL = ORIGIN
    try {
      at.proto = "http"
      await turnOn()
      await connected("sam")
      expect(await trip({ purpose: "sign-in" })).toBe("/")
      expect(await me()).toMatchObject({ id: "sam" })
      expect(google.form).toContain(encodeURIComponent(`${ORIGIN}/api/auth/callback/google`))
    } finally {
      process.env.AUTH_URL = ""
    }
  })

  it("ends when the person disconnects", async () => {
    await turnOn()
    await connected("sam")
    await trip({ purpose: "sign-in" })
    await C.disconnectGoogle("sam")
    expect(await me()).toBeNull()
  })
})

describe("coming back when it wasn't asked for", () => {
  beforeEach(async () => {
    await turnOn()
    await connected("sam")
  })

  it("does nothing without the cookies set on the way out", async () => {
    const s = state(await start({ purpose: "sign-in" }))
    jar.clear()
    expect(await comeBack({ code: "CODE", state: s })).toBe("/login?google=expired")
    expect(await me()).toBeNull()
  })

  it("does nothing with a missing or wrong state", async () => {
    await start({ purpose: "sign-in" })
    expect(await comeBack({ code: "CODE", state: "made-up" })).toBe("/login?google=expired")
    await start({ purpose: "sign-in" })
    expect(await comeBack({ code: "CODE" })).toBe("/login?google=expired")
    expect(await me()).toBeNull()
  })

  it("does nothing with an altered or old intent, or one used before", async () => {
    const back = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    const real = jar.get("hc_google")!
    jar.set("hc_google", `${real.slice(0, -2)}xx`)
    expect(await comeBack(back)).toBe("/login?google=expired")

    const next = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] })
    expect(await comeBack(next)).toBe("/login?google=expired")
    vi.useRealTimers()

    const once = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    expect(await comeBack(once)).toBe("/")
    jar.delete(SESSION)
    expect(await comeBack(once)).toBe("/login?google=expired")
    expect(await me()).toBeNull()
  })

  it("follows only the latest of two tabs", async () => {
    await C.disconnectGoogle("sam")
    await signIn("sam")
    const connect = { code: "CODE", state: state(await start({ purpose: "connect", userId: "sam" })) }
    await start({ purpose: "sign-in" })
    await comeBack(connect)
    expect(await C.userForGoogle("g1")).toBeNull()
  })

  it("lets the newer of two tabs finish after the older one comes back", async () => {
    const older = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    const newer = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    expect(await comeBack(older)).toBe("/login?google=expired")
    expect(await comeBack(newer)).toBe("/")
  })

  it("explains a cancel, a refused client and a network failure", async () => {
    expect(await comeBack({ error: "access_denied", state: state(await start({ purpose: "sign-in" })) })).toBe("/login?google=cancelled")
    google.token = "bad-client"
    expect(await trip({ purpose: "sign-in" })).toBe("/login?google=bad-client")
    google.token = "ok"
    const back = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    google.token = "down"
    expect(await comeBack(back)).toBe("/login?google=unreachable")
    expect(await me()).toBeNull()
  })

  it("recognises a lost check cookie even where the build has shortened error names", async () => {
    const back = { code: "CODE", state: state(await start({ purpose: "sign-in" })) }
    for (const name of [...jar.keys()]) if (name.includes("pkce")) jar.delete(name)
    const { InvalidCheck } = await import("../../node_modules/next-auth/node_modules/@auth/core/errors.js" as string)
    const shorten = vi.spyOn(InvalidCheck.prototype.constructor, "name", "get").mockReturnValue("r")
    expect(await comeBack(back)).toBe("/login?google=expired")
    shorten.mockRestore()
  })

  it("never logs a token, the code or the secret", async () => {
    await trip({ purpose: "sign-in" })
    google.token = "bad-client"
    await trip({ purpose: "sign-in" })
    expect(logged.length).toBeGreaterThan(0)
    for (const secret of ["ACCESS-TOKEN", "CODE", CLIENT.clientSecret, "eyJ"]) expect(logged.join("\n")).not.toContain(secret)
  })
})

describe("testing", () => {
  it("records a pass, connects nobody and leaves the session alone", async () => {
    await signIn("admin")
    const before = jar.get(SESSION)
    expect(await trip({ purpose: "test", userId: "admin" })).toBe(settingsWith("tested"))
    expect(await tested()).toBe(true)
    expect(jar.get(SESSION)).toBe(before)
    expect(await prisma.googleConnection.count()).toBe(0)
    expect((await S.loadGoogleSettings()).enabled).toBe(false)
  })

  it("doesn't count after the settings changed, or for someone who is no longer an admin", async () => {
    await signIn("admin")
    const back = { code: "CODE", state: state(await start({ purpose: "test", userId: "admin" })) }
    await S.saveGoogleClient({ clientId: CLIENT.clientId, clientSecret: "GOCSPX-new" })
    expect(await comeBack(back)).toBe(settingsWith("unavailable"))
    const again = { code: "CODE", state: state(await start({ purpose: "test", userId: "admin" })) }
    await prisma.user.update({ where: { id: "admin" }, data: { role: "USER" } })
    expect(await comeBack(again)).toBe(settingsWith("expired"))
    expect(await tested()).toBe(false)
  })
})

describe("connecting", () => {
  beforeEach(turnOn)

  it("connects the signed-in person and leaves the session alone", async () => {
    await signIn("sam")
    const before = jar.get(SESSION)
    expect(await trip({ purpose: "connect", userId: "sam" })).toBe(settingsWith("connected"))
    expect(await C.userForGoogle("g1")).toMatchObject({ id: "sam" })
    expect(jar.get(SESSION)).toBe(before)
  })

  it("says it took too long in Settings, where a signed-in person can see it", async () => {
    await signIn("sam")
    const back = { code: "CODE", state: state(await start({ purpose: "connect", userId: "sam" })) }
    jar.delete("hc_google") // browsers drop it after ten minutes
    expect(await comeBack(back)).toBe(settingsWith("expired"))
  })

  it("says when the Google account is someone else's, or the person has another", async () => {
    await connected("admin")
    await signIn("sam")
    expect(await trip({ purpose: "connect", userId: "sam" })).toBe(settingsWith("taken"))
    await connected("sam", "g2")
    google.sub = "g3"
    expect(await trip({ purpose: "connect", userId: "sam" })).toBe(settingsWith("has-other"))
    expect(await C.userForGoogle("g3")).toBeNull()
  })

  it("connects nothing after signing out, a password change, or as someone else", async () => {
    await signIn("sam")
    const go = async () => ({ code: "CODE", state: state(await start({ purpose: "connect", userId: "sam" })) })

    let back = await go()
    jar.delete(SESSION)
    expect(await comeBack(back)).toBe("/login?google=expired")

    await signIn("sam")
    back = await go()
    await signIn("admin")
    expect(await comeBack(back)).toBe(settingsWith("expired"))

    await signIn("sam")
    back = await go()
    await prisma.user.update({ where: { id: "sam" }, data: { sessionVersion: { increment: 1 } } })
    jar.delete(SESSION)
    await signIn("sam") // signed in again, but the password was checked before the change
    expect(await comeBack(back)).toBe(settingsWith("expired"))
    expect(await prisma.googleConnection.count()).toBe(0)
  })
})

describe("everything else", () => {
  it("doesn't touch Google or its settings for password, two-factor and session reads", async () => {
    await turnOn()
    const { encrypt } = await import("@/lib/secret-box")
    const SECRET = "JBSWY3DPEHPK3PXP"
    await prisma.twoFactor.create({ data: { userId: "sam", totpSecretEnc: encrypt(SECRET) } })
    await prisma.signInSettings.updateMany({ data: { googleSecretEnc: "broken" } })
    google.calls = 0
    const load = vi.spyOn(prisma.mailSettings, "findUnique")
    await signIn("admin")
    expect(await me()).toMatchObject({ id: "admin" })
    jar.clear()
    await expect(signIn("sam")).rejects.toThrow()
    await A.signIn("two-factor", { method: "app", code: totpCode(SECRET, totpStep(new Date())), redirect: false })
    expect(await me()).toMatchObject({ id: "sam" })
    expect(google.calls).toBe(0)
    expect(load).not.toHaveBeenCalled() // the public address, which only Google settings need here
    load.mockRestore()
  })

  it("gives nobody a session for asking the library directly", async () => {
    await turnOn()
    await connected("sam")
    for (const method of ["GET", "POST"] as const) {
      const r = await route[method](new NextRequest(`${ORIGIN}/api/auth/signin/google`, { method, headers: { host: at.host } }))
      expect(r.headers.get("location") ?? "").not.toContain("accounts.google.com")
    }
    const r = await route.POST(new NextRequest(`${ORIGIN}/api/auth/callback/google?code=CODE&state=x`, { method: "POST", headers: { host: at.host } }))
    expect(r.headers.getSetCookie().join()).not.toMatch(/session-token=[^;]{10}/)
  })
})
