import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ findUnique: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { userBrowser: db } }))

import { knownBrowser } from "./known-browser-server"
import { hashBrowserToken } from "./known-browser"

describe("knownBrowser", () => {
  beforeEach(() => vi.clearAllMocks())

  // The token changes at every sign-in on the browser. If failures were counted by it,
  // one person signing in would reset the count on another person's account.
  it("identifies the browser by its row, which stays the same when the token changes", async () => {
    db.findUnique.mockResolvedValue({ id: "row1" })
    expect(await knownBrowser("u1", "tok-1")).toBe("row1")
    expect(await knownBrowser("u1", "tok-2")).toBe("row1")
    expect(db.findUnique.mock.calls[0][0].where).toEqual({ tokenHash_userId: { tokenHash: hashBrowserToken("tok-1"), userId: "u1" } })
  })

  it("is null without a cookie or a row for this person", async () => {
    expect(await knownBrowser("u1", null)).toBeNull()
    db.findUnique.mockResolvedValue(null)
    expect(await knownBrowser("u1", "tok-1")).toBeNull()
  })
})
