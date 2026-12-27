import { afterEach, describe, expect, it } from "vitest"
import { decrypt, encrypt } from "../secret-box"
import { unreadableSecrets } from "./secret-notices"

const none = { mail: null, llm: null, pushUrl: null, pushToken: null, paperless: null, google: null, backup: null, apps: [] }
const all = { mail: "a", llm: "b", pushUrl: "c", pushToken: "d", paperless: "e", google: "i", backup: "f", apps: ["g", "h"] }

describe("unreadableSecrets", () => {
  it("is empty when nothing is stored or everything reads", () => {
    expect(unreadableSecrets(none, () => null)).toEqual([])
    expect(unreadableSecrets(all, (v) => v)).toEqual([])
  })

  it("names each one that can't be read, in order", () => {
    expect(unreadableSecrets(all, () => null)).toEqual([
      "Mail password", "AI key", "Push address", "Push token", "Paperless token", "Google sign-in secret", "Backup password", "Authenticator apps",
    ])
    expect(unreadableSecrets({ ...none, paperless: "e" }, () => null)).toEqual(["Paperless token"])
    expect(unreadableSecrets({ ...none, apps: ["g", "h"] }, (v) => (v === "g" ? v : null))).toEqual(["Authenticator apps"])
  })
})

describe("secret-box with a changed AUTH_SECRET", () => {
  const saved = process.env.AUTH_SECRET
  afterEach(() => {
    if (saved === undefined) delete process.env.AUTH_SECRET
    else process.env.AUTH_SECRET = saved
  })

  it("follows the secret in use, not an earlier one", () => {
    process.env.AUTH_SECRET = "first"
    const box = encrypt("hello")
    expect(decrypt(box)).toBe("hello")
    process.env.AUTH_SECRET = "second"
    expect(decrypt(box)).toBeNull()
    process.env.AUTH_SECRET = "first"
    expect(decrypt(box)).toBe("hello")
  })
})
