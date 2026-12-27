import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { cleanCode, hashEmailCode, hashRecoveryCode, hashTicketToken, newEmailCode, newRecoveryCodes, newTicketToken } from "./codes"

const saved = process.env.AUTH_SECRET
beforeEach(() => { process.env.AUTH_SECRET = "first" })
afterEach(() => {
  if (saved === undefined) delete process.env.AUTH_SECRET
  else process.env.AUTH_SECRET = saved
})

describe("recovery codes", () => {
  it("come in a set of ten different, readable ones", () => {
    const codes = newRecoveryCodes()
    expect(new Set(codes).size).toBe(10)
    for (const c of codes) expect(c).toMatch(/^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/)
  })

  it("match however they are typed", () => {
    const h = hashRecoveryCode("ABCD-EFGH-JKMN-PQRS")
    expect(hashRecoveryCode("abcdefghjkmnpqrs")).toBe(h)
    expect(hashRecoveryCode(" abcd efgh jkmn pqrs ")).toBe(h)
    expect(hashRecoveryCode("ABCD-EFGH-JKMN-PQRT")).not.toBe(h)
  })

  it("still match after AUTH_SECRET changes", () => {
    const h = hashRecoveryCode("ABCD-EFGH-JKMN-PQRS")
    process.env.AUTH_SECRET = "second"
    expect(hashRecoveryCode("ABCD-EFGH-JKMN-PQRS")).toBe(h)
  })
})

describe("email codes", () => {
  it("are always six digits", () => {
    for (let i = 0; i < 200; i++) expect(newEmailCode()).toMatch(/^\d{6}$/)
  })

  it("hash differently for each use and secret", () => {
    const h = hashEmailCode("123456", "ticket1")
    expect(hashEmailCode("123456", "ticket1")).toBe(h)
    expect(hashEmailCode("123456", "ticket2")).not.toBe(h)
    process.env.AUTH_SECRET = "second"
    expect(hashEmailCode("123456", "ticket1")).not.toBe(h)
  })
})

describe("tickets and input", () => {
  it("are random and stored hashed", () => {
    const t = newTicketToken()
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(hashTicketToken(t)).toMatch(/^[0-9a-f]{64}$/)
  })

  it("cleans what people type", () => {
    expect(cleanCode(" 123 456 ")).toBe("123456")
    expect(cleanCode(undefined)).toBe("")
    expect(cleanCode(123456)).toBe("")
  })
})
