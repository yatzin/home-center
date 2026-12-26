import { beforeAll, describe, expect, it, vi } from "vitest"
import path from "node:path"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { ArchiveReader } from "./archive"
import { createBackup } from "./backup"
import { appMigrations } from "./paths"
import { readRawSecrets } from "./raw-settings"
import { csvTables, loadReadable, rawPlacement } from "./readable"
import { applyPending, dryRun, stage, type RestorePaths } from "./restore"
import { openDb, releaseDbHandles } from "./snapshot"
import { createMigratedDb, tempDir } from "./test-support"
import { decrypt, encrypt } from "../secret-box"
import { hashRecoveryCode, newRecoveryCodes } from "../two-factor/codes"

vi.setConfig({ testTimeout: 30_000 })
beforeAll(() => { process.env.AUTH_SECRET = "two-factor-backup-secret" })

const TOTP = "JBSWY3DPEHPK3PXP"
const RECOVERY = newRecoveryCodes()[0]
type Kind = "app" | "email" | "none" | "old"

/** A household; "old" is one from before two-factor existed. */
async function household(kind: Kind) {
  const dir = await tempDir("hc-2fa-")
  const db = path.join(dir, "homecenter.db")
  await createMigratedDb(db, kind === "old" ? { upTo: "20261120120000_document_low_memory" } : {})
  const c = openDb(db)
  await c.execute(`INSERT INTO "User" (id, name, email, passwordHash, role) VALUES ('u1', 'A', 'a@example.test', 'h', 'ADMIN')`)
  if (kind === "app" || kind === "email") {
    await c.execute({ sql: `INSERT INTO "TwoFactor" (userId, totpSecretEnc, emailEnabled, updatedAt) VALUES ('u1', ?, ?, CURRENT_TIMESTAMP)`, args: kind === "app" ? [encrypt(TOTP), 0] : [null, 1] })
    await c.execute({ sql: `INSERT INTO "RecoveryCode" (id, userId, codeHash) VALUES ('r', 'u1', ?)`, args: [hashRecoveryCode(RECOVERY)] })
  }
  c.close()
  await releaseDbHandles()
  const paths: RestorePaths = { dbPath: db, uploadDir: path.join(dir, "uploads"), restoreDir: path.join(dir, "restore"), searchIndexPath: path.join(dir, "search.db") }
  return { dir, db, paths }
}

async function backupOf(kind: Kind, isProtected: boolean) {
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

describe("two-factor in backups", () => {
  it("a protected backup carries app secrets to a server with another AUTH_SECRET", async () => {
    const b = await backupOf("app", true)
    const { paths } = await household("none")
    await underAnotherSecret(async () => {
      expect((await check(b.path, paths)).secrets).toBe("carried")
      await stage({ paths })
      expect((await applyPending(paths)).applied).toBe(true)
      const text = await readFile(path.join(paths.restoreDir, "secrets.enc.json"), "utf8")
      expect(text).not.toContain(TOTP)
      expect(decrypt(JSON.parse(text).totpSecretsEnc.u1)).toBe(TOTP)
    })
  })

  it("a protected backup with nothing to carry says so", async () => {
    for (const kind of ["none", "email"] as const) {
      const { paths } = await household("none")
      expect((await check((await backupOf(kind, true)).path, paths)).manifest.hasSecrets).toBe(false)
    }
  })

  it("an unprotected backup leaves app secrets out, and reports whether they still read", async () => {
    const b = await backupOf("app", false)
    const r = await ArchiveReader.open(b.path)
    expect(r.entries()).not.toContain("secrets.json")
    await r.close()
    const { paths } = await household("none")
    expect((await check(b.path, paths)).secrets).toBe("same-secret")
    await underAnotherSecret(async () => {
      expect((await check(b.path, paths)).secrets).toBe("re-enter")
      await stage({ paths })
      await applyPending(paths)
      const c = openDb(paths.dbPath)
      expect((await c.execute(`SELECT codeHash FROM "RecoveryCode"`)).rows[0].codeHash).toBe(hashRecoveryCode(RECOVERY))
      c.close()
      await releaseDbHandles()
    })
  })

  it("a backup from before two-factor still restores", async () => {
    for (const isProtected of [false, true]) {
      const b = await backupOf("old", isProtected)
      const { paths } = await household("app")
      await check(b.path, paths)
      await stage({ paths })
      expect(await applyPending(paths)).toMatchObject({ applied: true, result: { status: "ok" } })
      expect(existsSync(paths.dbPath)).toBe(true)
    }
  })

  it("says when restoring would turn two-factor off for everyone", async () => {
    const cases: [Kind, Kind, boolean][] = [["app", "none", true], ["email", "old", true], ["app", "email", false], ["none", "app", false], ["none", "old", false], ["old", "none", false]]
    for (const [now, backup, loses] of cases) {
      const { paths } = await household(now)
      expect([now, backup, (await check((await backupOf(backup, false)).path, paths)).losesTwoFactor]).toEqual([now, backup, loses])
    }
  })

  it("also warns when only some people would lose it", async () => {
    const add = async (db: string, id: string, on: boolean) => {
      const c = openDb(db)
      await c.execute({ sql: `INSERT INTO "User" (id, name, email, passwordHash, role) VALUES (?, 'B', ?, 'h', 'USER')`, args: [id, `${id}@example.test`] })
      if (on) await c.execute({ sql: `INSERT INTO "TwoFactor" (userId, emailEnabled, updatedAt) VALUES (?, 1, CURRENT_TIMESTAMP)`, args: [id] })
      c.close()
      await releaseDbHandles()
    }
    const backup = await household("app")
    await add(backup.db, "u2", false)
    const b = await createBackup({ dbPath: backup.db, uploadDir: path.join(backup.dir, "u"), folder: path.join(backup.dir, "b"), workDir: path.join(backup.dir, "w"), appVersion: "t", protection: { mode: "none" } })
    const now = await household("app")
    await add(now.db, "u2", true)
    expect((await check(b.path, now.paths)).losesTwoFactor).toBe(true)
  })

  it("the readable export has nothing about two-factor", async () => {
    const { db } = await household("app")
    const { data } = await loadReadable(db, { kind: "all", includeHealth: true }, rawPlacement)
    const text = JSON.stringify([data, csvTables(data)])
    expect(text).not.toMatch(/totp|twoFactor|recoveryCode|codeHash|signInTicket|tokenHash/i)
    expect(text).not.toContain(hashRecoveryCode(RECOVERY))
  })
})
