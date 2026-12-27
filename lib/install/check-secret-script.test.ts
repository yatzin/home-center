import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

// Runs the real script the way npm does, in a folder with its own settings files.
const root = process.cwd()
let dir: string

beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "hc-check-secret-")) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function run(files: Record<string, string>, { event = "prestart", database = true } = {}) {
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text)
  if (database) writeFileSync(path.join(dir, "home.db"), "")
  // Compared in capitals: Windows may hold a second copy of a name in another case.
  const ours = ["AUTH_SECRET", "NEXTAUTH_SECRET", "DATABASE_URL", "NPM_LIFECYCLE_EVENT"]
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !ours.includes(k.toUpperCase()))), npm_lifecycle_event: event } as unknown as NodeJS.ProcessEnv
  const r = spawnSync(process.execPath, [path.join(root, "node_modules/tsx/dist/cli.mjs"), path.join(root, "scripts/check-secret.ts")], { cwd: dir, env, encoding: "utf8" })
  return { code: r.status, text: r.stderr }
}

const SETTINGS = 'DATABASE_URL="file:./home.db"\nAUTH_SECRET="a-private-secret"\n'

// Each case starts a program, which is slow on a busy computer.
describe("check-secret script", { timeout: 60_000 }, () => {
  it.each([
    [".env", "prestart"],
    [".env.local", "prestart"],
    [".env.production", "prestart"],
    [".env.production.local", "prestart"],
    [".env.local", "predev"],
    [".env.development", "predev"],
  ])("reads %s on %s, like the app does", (file, event) => {
    expect(run({ [file]: SETTINGS }, { event })).toEqual({ code: 0, text: "" })
  })

  it("lets .env.local win over .env, like the app does", () => {
    expect(run({ ".env": 'DATABASE_URL="file:./home.db"\nAUTH_SECRET=""\n', ".env.local": 'AUTH_SECRET="a-private-secret"\n' })).toEqual({ code: 0, text: "" })
  })

  it("still stops a new install without a secret", () => {
    const r = run({ ".env.local": 'DATABASE_URL="file:./home.db"\n' }, { database: false })
    expect(r.code).toBe(1)
    expect(r.text).toContain("HomeCenter did not start: AUTH_SECRET is not set.")
  })

  it("doesn't claim nobody can sign in when the older name is set", () => {
    const r = run({ ".env": 'DATABASE_URL="file:./home.db"\nNEXTAUTH_SECRET="a-private-secret"\n' })
    expect(r.code).toBe(0)
    expect(r.text).not.toContain("nobody can sign in")
    expect(r.text).toContain("Set AUTH_SECRET to the same value")
    expect(r.text).not.toContain("a-private-secret")
  })
})
