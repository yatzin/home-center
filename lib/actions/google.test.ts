import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ raw: null as null | { user: Record<string, unknown> } }))
const m = vi.hoisted(() => ({
  startGoogle: vi.fn(async (): Promise<{ url: string } | { problem: string }> => ({ url: "https://accounts.google.com/x" })),
  passwordError: vi.fn(async (_id: string, pw: unknown) => (pw === "right" ? null : { error: "Your current password is not correct." })),
  saveGoogleClient: vi.fn(async () => ({ success: true })),
  setGoogleEnabled: vi.fn(async () => ({ success: true })),
  disconnectGoogle: vi.fn(async () => undefined),
}))
vi.mock("@/auth", async () => {
  const { withoutPendingSteps } = await import("@/lib/auth-session")
  return { auth: async () => withoutPendingSteps(h.raw as never) }
})
vi.mock("@/lib/google/auth", () => ({ startGoogle: m.startGoogle }))
vi.mock("@/lib/google/settings-server", () => ({ saveGoogleClient: m.saveGoogleClient, setGoogleEnabled: m.setGoogleEnabled }))
vi.mock("@/lib/google/connect-server", () => ({ disconnectGoogle: m.disconnectGoogle }))
vi.mock("@/lib/two-factor/enroll-server", () => ({ passwordError: m.passwordError }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`) } }))

import * as a from "./google"

const user = (over = {}) => ({ user: { id: "u1", role: "USER", mustResetPassword: false, mustSetUpTwoFactor: false, ...over } })
const ADMIN = [() => a.saveGoogleSettings({ clientId: "x", clientSecret: "y" }), () => a.testGoogle(), () => a.switchGoogle(true), () => a.disconnectUserGoogle("u2")]
const OWN = [() => a.connectMyGoogle("right"), () => a.disconnectMyGoogle("right")]
const nothingHappened = () => {
  for (const fn of [m.startGoogle, m.saveGoogleClient, m.setGoogleEnabled, m.disconnectGoogle]) expect(fn).not.toHaveBeenCalled()
}
beforeEach(() => vi.clearAllMocks())

describe("Google actions", () => {
  it("keep the setup and other people's connections to admins", async () => {
    h.raw = user()
    for (const run of ADMIN) await expect(run()).rejects.toThrow("redirect /")
    nothingHappened()
    h.raw = user({ role: "ADMIN" })
    for (const run of ADMIN) expect(await run()).not.toHaveProperty("error")
    expect(m.startGoogle).toHaveBeenCalledWith({ purpose: "test", userId: "u1" })
    expect(m.disconnectGoogle).toHaveBeenCalledWith("u2")
  })

  it("ask for the password before connecting or disconnecting your own", async () => {
    h.raw = user()
    expect(await a.connectMyGoogle("wrong")).toHaveProperty("error")
    expect(await a.disconnectMyGoogle("wrong")).toHaveProperty("error")
    nothingHappened()
    expect(await a.connectMyGoogle("right")).toEqual({ url: "https://accounts.google.com/x" })
    expect(m.startGoogle).toHaveBeenCalledWith({ purpose: "connect", userId: "u1" })
    expect(await a.disconnectMyGoogle("right")).toEqual({ success: true })
    expect(m.disconnectGoogle).toHaveBeenCalledWith("u1")
  })

  it("send an admin to their own card for their own connection", async () => {
    h.raw = user({ role: "ADMIN" })
    expect(await a.disconnectUserGoogle("u1")).toHaveProperty("error")
    nothingHappened()
  })

  it("allow nothing signed out or while a forced step is owed", async () => {
    for (const raw of [null, user({ role: "ADMIN", mustResetPassword: true }), user({ role: "ADMIN", mustSetUpTwoFactor: true })]) {
      h.raw = raw
      for (const run of [...ADMIN, ...OWN]) await expect(run()).rejects.toThrow("redirect")
    }
    nothingHappened()
  })

  it("explain why a trip couldn't start", async () => {
    h.raw = user({ role: "ADMIN" })
    m.startGoogle.mockResolvedValue({ problem: "unreachable" })
    expect(await a.testGoogle()).toEqual({ error: expect.stringContaining("couldn't reach Google") })
    await expect(a.signInWithGoogle()).rejects.toThrow("redirect /login?google=unreachable")
    m.startGoogle.mockResolvedValue({ url: "https://accounts.google.com/x" })
    await expect(a.signInWithGoogle()).rejects.toThrow("redirect https://accounts.google.com/x")
    expect(m.startGoogle).toHaveBeenLastCalledWith({ purpose: "sign-in" })
  })
})
