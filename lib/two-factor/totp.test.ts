import { describe, expect, it } from "vitest"
import { base32, matchTotp, newTotpSecret, totpCode, totpStep, totpUri } from "./totp"

// RFC 6238, appendix B (SHA-1), last six digits.
const RFC_SECRET = base32(Buffer.from("12345678901234567890"))
const VECTORS: [number, string][] = [
  [59, "287082"], [1111111109, "081804"], [1111111111, "050471"], [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"],
]
const at = (seconds: number) => new Date(seconds * 1000)

describe("totp", () => {
  it.each(VECTORS)("matches the RFC vector at %i seconds", (t, code) => {
    expect(totpCode(RFC_SECRET, totpStep(at(t)))).toBe(code)
  })

  it("makes a 160-bit base32 secret", () => {
    expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/)
    expect(newTotpSecret()).not.toBe(newTotpSecret())
  })

  it("accepts one step either way and no more", () => {
    const now = at(1234567890)
    const step = totpStep(now)
    for (const d of [-1, 0, 1]) expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step + d), now, null)).toBe(step + d)
    for (const d of [-2, 2]) expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step + d), now, null)).toBeNull()
  })

  it("never accepts a step at or below the last one used", () => {
    const now = at(1234567890)
    const step = totpStep(now)
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now, step)).toBeNull()
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), now, step)).toBeNull()
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now, step)).toBe(step + 1)
  })

  it("allows a space in the code and refuses anything else", () => {
    const now = at(59)
    expect(matchTotp(RFC_SECRET, "287 082", now, null)).toBe(1)
    for (const bad of ["", "28708", "2870822", "28708a", "abcdef"]) expect(matchTotp(RFC_SECRET, bad, now, null)).toBeNull()
  })

  it("builds an address authenticator apps understand", () => {
    const uri = new URL(totpUri("ABC234", "a+b@x.com"))
    expect(uri.protocol).toBe("otpauth:")
    expect(decodeURIComponent(uri.pathname)).toContain("HomeCenter:a+b@x.com")
    expect(uri.href).toContain("a%2Bb%40x.com")
    expect(Object.fromEntries(uri.searchParams)).toEqual({ secret: "ABC234", issuer: "HomeCenter", algorithm: "SHA1", digits: "6", period: "30" })
  })
})
