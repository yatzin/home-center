import { describe, expect, it } from "vitest"
import { DEFAULT_REMEMBER_DAYS, isRemembered, mustSetUp, parseRememberDays } from "./policy"

const DAY = 86_400_000
const now = new Date("2026-12-26T12:00:00Z")
const used = (ms: number) => ({ rememberedAt: new Date(0), lastUsedAt: new Date(now.getTime() - ms) })

describe("isRemembered", () => {
  it("counts from the last use, up to and including the last moment", () => {
    expect(isRemembered(used(90 * DAY), 90, now)).toBe(true)
    expect(isRemembered(used(90 * DAY + 1), 90, now)).toBe(false)
  })

  it("applies a shorter period to computers already remembered", () => {
    expect(isRemembered(used(40 * DAY), 90, now)).toBe(true)
    expect(isRemembered(used(40 * DAY), 30, now)).toBe(false)
  })

  it("never runs out at 0, which means forever", () => {
    expect(isRemembered(used(5000 * DAY), 0, now)).toBe(true)
  })

  it("is false for a browser that was never remembered", () => {
    expect(isRemembered({ rememberedAt: null, lastUsedAt: now }, 0, now)).toBe(false)
  })
})

describe("parseRememberDays", () => {
  it("takes whole days from 0 to 400", () => {
    for (const n of [0, 1, 30, 90, 400]) expect(parseRememberDays(n)).toBe(n)
    expect(parseRememberDays("45")).toBe(45)
    for (const bad of [-1, 401, 1.5, "", " ", "abc", null, undefined, NaN]) expect(parseRememberDays(bad)).toBeNull()
    expect(DEFAULT_REMEMBER_DAYS).toBe(90)
  })
})

describe("mustSetUp", () => {
  it("asks only people the rule covers who have no method", () => {
    for (const role of ["ADMIN", "USER"]) {
      expect(mustSetUp("NOBODY", role, false)).toBe(false)
      expect(mustSetUp("EVERYONE", role, false)).toBe(true)
      expect(mustSetUp("EVERYONE", role, true)).toBe(false)
    }
    expect(mustSetUp("ADMINS", "ADMIN", false)).toBe(true)
    expect(mustSetUp("ADMINS", "ADMIN", true)).toBe(false)
    expect(mustSetUp("ADMINS", "USER", false)).toBe(false)
  })
})
