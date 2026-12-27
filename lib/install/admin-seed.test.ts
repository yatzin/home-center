import { describe, expect, it } from "vitest"
import { adminSeed } from "./admin-seed"

describe("adminSeed", () => {
  it("uses the default and forces a change when nothing is set", () => {
    expect(adminSeed({})).toEqual({ name: "Admin", email: "admin@localhost", password: "changeme", mustResetPassword: true })
  })

  it("treats blank values as not set", () => {
    expect(adminSeed({ ADMIN_NAME: " ", ADMIN_EMAIL: "", ADMIN_PASSWORD: "" })).toEqual(adminSeed({}))
  })

  it("forces a change when changeme was set explicitly", () => {
    expect(adminSeed({ ADMIN_PASSWORD: "changeme" }).mustResetPassword).toBe(true)
  })

  it("keeps a chosen password and tidies the email", () => {
    expect(adminSeed({ ADMIN_EMAIL: " Me@X.com ", ADMIN_PASSWORD: "my own one" })).toMatchObject({
      email: "me@x.com",
      password: "my own one",
      mustResetPassword: false,
    })
  })
})
