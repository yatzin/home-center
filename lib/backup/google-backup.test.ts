import { beforeAll, describe, expect, it, vi } from "vitest"
import path from "node:path"
import { readFile } from "node:fs/promises"
import { ArchiveReader } from "./archive"
import { createBackup } from "./backup"
import { appMigrations } from "./paths"
import { readRawSecrets } from "./raw-settings"
import { csvTables, loadReadable, rawPlacement } from "./readable"
import { applyPending, dryRun, stage, type RestorePaths } from "./restore"
import { openDb, releaseDbHandles } from "./snapshot"
import { createMigratedDb, tempDir } from "./test-support"
import { googleBlocks, googleFingerprint } from "../google/availability"
import { decrypt, encrypt } from "../secret-box"

vi.setConfig({ testTimeout: 30_000 })
beforeAll(() => { process.env.AUTH_SECRET = "google-backup-secret" })

const ID = "abc.apps.googleusercontent.com"
const SECRET = "GOCSPX-hidden"
const HOME = "https://home.example.com"

/** "old" is a household from before Google sign-in existed. */
async function household(kind: "google" | "none" | "old") {
  const dir = await tempDir("hc-google-backup-")
  const db = path.join(dir, "homecenter.db")
  await createMigratedDb(db, kind === "old" ? { upTo: "20261226181941_two_factor" } : {})
  const c = openDb(db)
  await c.execute(`INSERT INTO "User" (id, name, email, passwordHash, role) VALUES ('u1', 'A', 'a@example.test', 'h', 'ADMIN')`)
  if (kind === "google") {
    await c.execute({
      sql: `INSERT INTO "SignInSettings" (id, googleEnabled, googleClientId, googleSecretEnc, googleTested, updatedAt) VALUES ('singleton', 1, ?, ?, ?, CURRENT_TIMESTAMP)`,
      args: [ID, encrypt(SECRET), googleFingerprint({ publicUrl: HOME, clientId: ID, clientSecret: SECRET })],
    })
    await c.execute(`INSERT INTO "GoogleConnection" (userId, googleId, email) VALUES ('u1', 'google-sub-1', 'someone@gmail.com')`)
  }
  c.close()
  await releaseDbHandles()
  const paths: RestorePaths = { dbPath: db, uploadDir: path.join(dir, "uploads"), restoreDir: path.join(dir, "restore"), searchIndexPath: path.join(dir, "search.db") }
  return { dir, db, paths }
}

async function backupOf(kind: "google" | "old", isProtected: boolean) {
  const { dir, db } = await household(kind)
  return createBackup({
    dbPath: db, uploadDir: path.join(dir, "uploads"), folder: path.join(dir, "backups"), workDir: path.join(dir, "work"), appVersion: "t",
    protection: isProtected ? { mode: "password", password: "abcdef" } : { mode: "none" }, secrets: await readRawSecrets(db),
  })
}

async function check(archivePath: string, paths: RestorePaths) {
  const d = await dryRun({ archivePath, secret: { password: "abcdef" }, paths, known: await appMigrations() })
  if (!d.ok) throw new Error(d.error)
  return d
}

async function underAnotherSecret(run: () => Promise<void>) {
  const before = process.env.AUTH_SECRET
  process.env.AUTH_SECRET = "a-different-secret"
  try { await run() } finally { process.env.AUTH_SECRET = before }
}

describe("Google sign-in in backups", () => {
  it("a protected backup carries the client secret to a server with another AUTH_SECRET", async () => {
    const b = await backupOf("google", true)
    const { paths } = await household("none")
    await underAnotherSecret(async () => {
      expect((await check(b.path, paths)).secrets).toBe("carried")
      await stage({ paths })
      expect((await applyPending(paths)).applied).toBe(true)
      const text = await readFile(path.join(paths.restoreDir, "secrets.enc.json"), "utf8")
      expect(text).not.toContain(SECRET)
      const clientSecret = decrypt(JSON.parse(text).googleClientSecretEnc)
      expect(clientSecret).toBe(SECRET)

      // The test that was passed counts at the same address, and nowhere else.
      const c = openDb(paths.dbPath)
      const row = (await c.execute(`SELECT googleTested FROM "SignInSettings"`)).rows[0]
      c.close()
      await releaseDbHandles()
      const setup = { authUrl: null, openedAt: null, clientId: ID, clientSecret, secretUnreadable: false, testedFingerprint: row.googleTested as string }
      expect(googleBlocks({ ...setup, publicUrl: HOME })).toEqual([])
      expect(googleBlocks({ ...setup, publicUrl: "https://new.example.com" })).toEqual(["not-tested"])
    })
  })

  it("an unprotected backup leaves it out, and reports whether it still reads", async () => {
    const b = await backupOf("google", false)
    const r = await ArchiveReader.open(b.path)
    expect(r.entries()).not.toContain("secrets.json")
    await r.close()
    const { paths } = await household("none")
    expect((await check(b.path, paths)).secrets).toBe("same-secret")
    await underAnotherSecret(async () => expect((await check(b.path, paths)).secrets).toBe("re-enter"))
  })

  it("a backup from before Google sign-in still restores", async () => {
    for (const isProtected of [false, true]) {
      const b = await backupOf("old", isProtected)
      const { paths } = await household("google")
      expect((await check(b.path, paths)).secrets).toBe("none")
      await stage({ paths })
      expect(await applyPending(paths)).toMatchObject({ applied: true, result: { status: "ok" } })
    }
  })

  it("the readable export has nothing about it", async () => {
    const { db } = await household("google")
    const { data } = await loadReadable(db, { kind: "all", includeHealth: true }, rawPlacement)
    expect(JSON.stringify([data, csvTables(data)])).not.toMatch(/googleId|google-sub|googleSecret|someone@gmail|googleusercontent/i)
  })
})
