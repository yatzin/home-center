import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ raw: null as null | { user: Record<string, unknown> } }))
const enroll = vi.hoisted(() => Object.fromEntries(["startApp", "confirmApp", "disableApp", "startEmail", "confirmEmail", "disableEmail", "replaceRecoveryCodes", "confirmEmailChange"].map((k) => [k, vi.fn(async () => ({ success: true }))])))
const policy = vi.hoisted(() => ({ saveSignInPolicy: vi.fn(async () => ({ success: true })) }))
vi.mock("@/auth", async () => {
  const { withoutPendingSteps } = await import("@/lib/auth-session")
  return { authWithPendingSteps: async () => h.raw, auth: async () => withoutPendingSteps(h.raw as never) }
})
vi.mock("@/lib/two-factor/enroll-server", () => enroll)
vi.mock("@/lib/two-factor/policy-server", () => policy)
vi.mock("@/lib/known-browser-server", () => ({ forgetComputers: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`) } }))

import * as actions from "./two-factor"

const user = (over = {}) => ({ user: { id: "u1", role: "USER", mustResetPassword: false, mustSetUpTwoFactor: false, ...over } })
const SETUP = [() => actions.startAppSetup("pw"), () => actions.confirmAppSetup("1"), () => actions.startEmailSetup("pw"), () => actions.confirmEmailSetup("1")]
const REST = [() => actions.turnOffApp("pw"), () => actions.turnOffEmail("pw"), () => actions.makeRecoveryCodes("pw"), () => actions.forgetRememberedComputer(), () => actions.confirmNewEmail("1")]
const saveRules = () => actions.updateSignInPolicy({ requireTwoFactor: "NOBODY", rememberDays: 90 })

beforeEach(() => vi.clearAllMocks())

describe("two-factor actions", () => {
  it("work for a signed-in person, on their own account only", async () => {
    h.raw = user()
    for (const run of [...SETUP, ...REST]) await run()
    for (const fn of Object.values(enroll)) expect((fn.mock.calls as unknown[][])[0][0]).toBe("u1")
  })

  it("allow only setup while setup is what's owed", async () => {
    h.raw = user({ mustSetUpTwoFactor: true, role: "ADMIN" })
    for (const run of SETUP) await expect(run()).resolves.toBeTruthy()
    for (const run of [...REST, saveRules]) await expect(run()).rejects.toThrow("redirect")
  })

  it("allow nothing while a password change is owed, or signed out", async () => {
    for (const raw of [user({ mustResetPassword: true, mustSetUpTwoFactor: true }), user({ mustResetPassword: true }), null]) {
      h.raw = raw
      for (const run of [...SETUP, ...REST, saveRules]) await expect(run()).rejects.toThrow("redirect")
    }
  })

  it("keep the household rules for admins", async () => {
    h.raw = user()
    await expect(saveRules()).rejects.toThrow("redirect")
    expect(policy.saveSignInPolicy).not.toHaveBeenCalled()
    h.raw = user({ role: "ADMIN" })
    expect(await saveRules()).toEqual({ success: true })
  })
})
