import { describe, expect, it, vi } from "vitest"

vi.mock("@/auth", () => ({ authWithPendingSteps: (fn: unknown) => fn }))
import proxy from "@/proxy"

const to = (path: string, user: object | null) => {
  const url = new URL(path, "http://localhost:3000")
  const r = (proxy as unknown as (req: object) => Response)({ nextUrl: url, url: url.href, auth: user && { user } })
  const location = r.headers.get("location")
  return location ? new URL(location).pathname : null
}
const none = { mustResetPassword: false, mustSetUpTwoFactor: false }

describe("proxy", () => {
  it("sends someone who must set up two-factor there, from everywhere but there", () => {
    const user = { ...none, mustSetUpTwoFactor: true }
    for (const path of ["/", "/settings", "/change-password", "/api/export"]) expect(to(path, user)).toBe("/set-up-two-factor")
    expect(to("/set-up-two-factor", user)).toBeNull()
  })

  it("asks for a new password first when both are owed", () => {
    const user = { mustResetPassword: true, mustSetUpTwoFactor: true }
    for (const path of ["/", "/set-up-two-factor"]) expect(to(path, user)).toBe("/change-password")
    expect(to("/change-password", user)).toBeNull()
  })

  it("leaves everyone else alone, and signed-out people at the door", () => {
    expect(to("/", none)).toBeNull()
    expect(to("/settings", null)).toBe("/login")
    expect(to("/login/code", null)).toBeNull()
  })
})
