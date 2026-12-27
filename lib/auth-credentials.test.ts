import { describe, expect, it, vi } from "vitest"
import { DUMMY_HASH, verifyLogin, type LoginDeps } from "./auth-credentials"
import { createLoginThrottle } from "./login-throttle"

const user = { id: "u1", name: "Sam", email: "a@x.com", role: "ADMIN", mustResetPassword: false, sessionVersion: 4, passwordHash: "$2b$12$real" }

function deps(over: Partial<LoginDeps> = {}): LoginDeps {
  return {
    findUser: vi.fn(async (email: string) => (email === user.email ? user : null)),
    compare: vi.fn(async (pw: string, hash: string) => pw === "right" && hash === user.passwordHash),
    requirePasswordChange: vi.fn(async () => {}),
    knownBrowser: vi.fn(async () => null),
    throttle: createLoginThrottle({ perEmail: 2, perIp: 10, windowMs: 60_000 }),
    ...over,
  }
}

describe("verifyLogin", () => {
  it("signs in with the right password", async () => {
    const r = await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", deps())
    expect(r).toEqual({ status: "ok", user: { id: "u1", name: "Sam", email: "a@x.com", role: "ADMIN", mustResetPassword: false, sessionVersion: 4 } })
  })

  it("looks the address up trimmed and lower-cased", async () => {
    const d = deps()
    const r = await verifyLogin({ email: "  A@X.com ", password: "right" }, "1.1.1.1", d)
    expect(r.status).toBe("ok")
    expect(d.findUser).toHaveBeenCalledWith("a@x.com")
  })

  it("rejects a wrong password", async () => {
    const r = await verifyLogin({ email: "a@x.com", password: "wrong" }, "1.1.1.1", deps())
    expect(r.status).toBe("invalid")
  })

  it("still checks a password when the email has no account, so both take as long", async () => {
    const d = deps()
    const r = await verifyLogin({ email: "nobody@x.com", password: "x" }, "1.1.1.1", d)
    expect(r.status).toBe("invalid")
    expect(d.compare).toHaveBeenCalledWith("x", DUMMY_HASH)
  })

  it("rejects malformed input without looking anything up", async () => {
    const d = deps()
    const r = await verifyLogin({ email: "", password: "" }, "1.1.1.1", d)
    expect(r.status).toBe("invalid")
    expect(d.findUser).not.toHaveBeenCalled()
  })

  it("refuses further attempts once the limit is reached, even with the right password", async () => {
    const d = deps()
    await verifyLogin({ email: "a@x.com", password: "wrong" }, "1.1.1.1", d)
    await verifyLogin({ email: "a@x.com", password: "wrong" }, "1.1.1.1", d)
    const r = await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", d)
    expect(r.status).toBe("throttled")
  })

  it("does not check the password at all while throttled", async () => {
    const d = deps()
    await verifyLogin({ email: "a@x.com", password: "wrong" }, "1.1.1.1", d)
    await verifyLogin({ email: "a@x.com", password: "wrong" }, "1.1.1.1", d)
    vi.mocked(d.compare).mockClear()
    await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", d)
    expect(d.compare).not.toHaveBeenCalled()
  })

  it("counts attempts on unknown emails too", async () => {
    const d = deps()
    await verifyLogin({ email: "nobody@x.com", password: "x" }, "1.1.1.1", d)
    await verifyLogin({ email: "nobody@x.com", password: "x" }, "1.1.1.1", d)
    const r = await verifyLogin({ email: "nobody@x.com", password: "x" }, "1.1.1.1", d)
    expect(r.status).toBe("throttled")
  })

  it("makes an account still on the default password choose a new one", async () => {
    const d = deps({ compare: vi.fn(async (pw: string) => pw === "changeme") })
    const r = await verifyLogin({ email: "a@x.com", password: "changeme" }, "1.1.1.1", d)
    expect(r).toMatchObject({ status: "ok", user: { mustResetPassword: true } })
    expect(d.requirePasswordChange).toHaveBeenCalledTimes(1)
    expect(d.requirePasswordChange).toHaveBeenCalledWith("u1")
  })

  it("leaves the change flag alone for other passwords, a wrong default, or one already set", async () => {
    const d = deps()
    await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", d)
    await verifyLogin({ email: "a@x.com", password: "changeme" }, "1.1.1.1", d)
    expect(d.requirePasswordChange).not.toHaveBeenCalled()
    const set = deps({ findUser: async () => ({ ...user, mustResetPassword: true }), compare: async () => true })
    await verifyLogin({ email: "a@x.com", password: "changeme" }, "1.1.1.1", set)
    expect(set.requirePasswordChange).not.toHaveBeenCalled()
  })

  it("lets a known browser in while strangers have the email blocked", async () => {
    const d = deps()
    for (const ip of ["6.6.6.1", "6.6.6.2"]) await verifyLogin({ email: "a@x.com", password: "wrong" }, ip, d)
    expect((await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", d)).status).toBe("throttled")
    const known = { ...d, knownBrowser: vi.fn(async () => "hash1") }
    expect((await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", known)).status).toBe("ok")
    expect(known.knownBrowser).toHaveBeenCalledWith("u1")
  })

  it("still limits guesses from a known browser", async () => {
    const d = deps({ knownBrowser: async () => "hash1" })
    for (let i = 0; i < 2; i++) await verifyLogin({ email: "a@x.com", password: "wrong" }, "1.1.1.1", d)
    expect((await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", d)).status).toBe("throttled")
  })

  it("holds the limit when many guesses arrive at once", async () => {
    for (const browser of [null, "row1"]) {
      const d = deps({ knownBrowser: async () => browser })
      await Promise.all(Array.from({ length: 20 }, () => verifyLogin({ email: "a@x.com", password: "wrong" }, "1.1.1.1", d)))
      expect(d.compare).toHaveBeenCalledTimes(2)
    }
  })

  it("doesn't count successful sign-ins against the address", async () => {
    const d = deps({ throttle: createLoginThrottle({ perEmail: 5, perIp: 2, windowMs: 60_000 }) })
    for (let i = 0; i < 4; i++) expect((await verifyLogin({ email: "a@x.com", password: "right" }, "1.1.1.1", d)).status).toBe("ok")
  })

  it("doesn't look for a known browser when the email has no account", async () => {
    const d = deps()
    await verifyLogin({ email: "nobody@x.com", password: "x" }, "1.1.1.1", d)
    expect(d.knownBrowser).not.toHaveBeenCalled()
  })
})
