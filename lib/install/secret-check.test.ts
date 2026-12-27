import { describe, expect, it } from "vitest"
import { secretBootDecision, secretState } from "./secret-check"

// The value once shipped in docker-compose.yml. It is already public, so it can stand here.
const PUBLIC_VALUE = "q8fJZ3n0X9pQe2vT7yB1kR4mL6cW8dS0uA5hN3zP9io="

describe("secretState", () => {
  it("tells a missing, a published and a private secret apart", () => {
    expect(secretState(undefined)).toBe("missing")
    expect(secretState("  ")).toBe("missing")
    expect(secretState(PUBLIC_VALUE)).toBe("public")
    expect(secretState(` ${PUBLIC_VALUE} `)).toBe("public")
    expect(secretState("a-private-secret")).toBe("ok")
  })

  it("knows the older name, which sign-in only uses when AUTH_SECRET is absent", () => {
    expect(secretState(undefined, "a-private-secret")).toBe("old-name")
    expect(secretState("", "a-private-secret")).toBe("missing")
    expect(secretState("a-private-secret", "another")).toBe("ok")
    expect(secretState(undefined, " ")).toBe("missing")
  })
})

describe("secretBootDecision", () => {
  it("says nothing when the secret is fine", () => {
    expect(secretBootDecision("ok", false)).toEqual({ exitCode: 0, lines: [] })
    expect(secretBootDecision("ok", true)).toEqual({ exitCode: 0, lines: [] })
  })

  it("stops a new install", () => {
    expect(secretBootDecision("missing", false).exitCode).toBe(1)
    expect(secretBootDecision("public", false).exitCode).toBe(1)
  })

  it("never stops an existing install", () => {
    expect(secretBootDecision("missing", true).exitCode).toBe(0)
    expect(secretBootDecision("old-name", true).exitCode).toBe(0)
    expect(secretBootDecision("public", true).exitCode).toBe(0)
  })

  it("explains the fix without printing the secret", () => {
    for (const state of ["missing", "public"] as const)
      for (const exists of [true, false]) {
        const text = secretBootDecision(state, exists).lines.join("\n")
        expect(text).toContain("openssl rand -base64 32")
        expect(text).not.toContain(PUBLIC_VALUE)
      }
  })
})
