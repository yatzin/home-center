import { describe, expect, it } from "vitest"
import { addressProblem, redirectUri } from "./address"
import { BLOCK_TEXT, googleBlocks, googleFingerprint, type GoogleCheck } from "./availability"

describe("addressProblem", () => {
  it.each([
    [null, "missing"],
    ["not an address", "missing"],
    ["http://home.example.com", "http"],
    ["https://192.168.1.5", "ip"],
    ["https://192.168.1.5:3000", "ip"],
    ["http://192.168.1.5:3000", "ip"],
    ["https://[fd00::1]", "ip"],
    ["https://nas", "single-word"],
    ["https://nas.local", "local-name"],
    ["https://nas.lan", "local-name"],
    ["https://nas.internal", "local-name"],
    ["https://nas.home.arpa", "local-name"],
  ])("refuses %s as %s", (url, problem) => expect(addressProblem(url)).toBe(problem))

  it.each(["https://home.example.com", "https://home.example.com:8443", "http://localhost:3000"])("allows %s", (url) => expect(addressProblem(url)).toBeNull())

  it("gives Google the origin only", () => {
    expect(redirectUri("https://home.example.com:8443/app")).toBe("https://home.example.com:8443/api/auth/callback/google")
  })
})

const good = { publicUrl: "https://home.example.com", clientId: "id.apps.googleusercontent.com", clientSecret: "s3cret" }
const ready: GoogleCheck = { ...good, authUrl: null, openedAt: null, secretUnreadable: false, testedFingerprint: googleFingerprint(good) }

describe("googleBlocks", () => {
  it("is empty when everything is right", () => {
    expect(googleBlocks(ready)).toEqual([])
    expect(googleBlocks({ ...ready, authUrl: "https://home.example.com/", openedAt: "https://home.example.com" })).toEqual([])
  })

  it("asks for a new test when the address, ID or secret changes", () => {
    for (const change of [{ publicUrl: "https://other.example.com" }, { clientId: "other" }, { clientSecret: "other" }]) {
      expect(googleBlocks({ ...ready, ...change })).toEqual(["not-tested"])
      expect(googleFingerprint({ ...good, ...change })).not.toBe(googleFingerprint(good))
    }
  })

  it("says when AUTH_URL or the address in use points elsewhere", () => {
    expect(googleBlocks({ ...ready, authUrl: "http://192.168.1.5:3000" })).toEqual(["auth-url-differs"])
    expect(googleBlocks({ ...ready, openedAt: "http://192.168.1.5:3000" })).toEqual(["opened-elsewhere"])
  })

  it("blames the proxy, not the address, when only HTTPS is hidden", () => {
    expect(googleBlocks({ ...ready, openedAt: "http://home.example.com" })).toEqual(["https-hidden"])
    expect(BLOCK_TEXT["https-hidden"]).toMatch(/AUTH_URL.*X-Forwarded-Proto/)
  })

  it("accepts a proxy that hides HTTPS when AUTH_URL gives the address", () => {
    expect(googleBlocks({ ...ready, authUrl: "https://home.example.com", openedAt: "http://home.example.com" })).toEqual([])
  })

  it("lists what is missing in the order it is set up", () => {
    expect(googleBlocks({ publicUrl: null, authUrl: null, openedAt: null, clientId: null, clientSecret: null, secretUnreadable: false, testedFingerprint: null })).toEqual(["missing", "no-client-id", "no-secret", "not-tested"])
    expect(googleBlocks({ ...ready, clientSecret: null, secretUnreadable: true })).toEqual(["secret-unreadable", "not-tested"])
  })

  it("explains every reason in a sentence", () => {
    for (const text of Object.values(BLOCK_TEXT)) expect(text).toMatch(/^[A-Z].{20,}\.$/)
  })
})
