import { describe, expect, it } from "vitest"
import { BROWSER_COOKIE, browserLabel, hashBrowserToken, newBrowserToken, readBrowserToken } from "./known-browser"

describe("browser token", () => {
  it("is read back from among other cookies", () => {
    const token = newBrowserToken()
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(newBrowserToken()).not.toBe(token)
    expect(readBrowserToken(`a=1; ${BROWSER_COOKIE}=${token}; b=2`)).toBe(token)
  })

  it("ignores missing and malformed values", () => {
    expect(readBrowserToken(null)).toBeNull()
    expect(readBrowserToken("a=1")).toBeNull()
    expect(readBrowserToken(`${BROWSER_COOKIE}=short`)).toBeNull()
    expect(readBrowserToken(`${BROWSER_COOKIE}=${"!".repeat(43)}`)).toBeNull()
    expect(readBrowserToken(`x${BROWSER_COOKIE}=${newBrowserToken()}`)).toBeNull()
  })

  it("is stored as a SHA-256 hash", () => {
    expect(hashBrowserToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
  })
})

describe("browserLabel", () => {
  it("names the browser and system without keeping the raw header", () => {
    const win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
    expect(browserLabel(win)).toBe("Chrome on Windows")
    expect(browserLabel(`${win} Edg/130.0.0.0`)).toBe("Edge on Windows")
    expect(browserLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iPhone")
    expect(browserLabel("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0")).toBe("Firefox on Linux")
    expect(browserLabel("curl/8")).toBeNull()
    expect(browserLabel(null)).toBeNull()
  })
})
