import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { createClient } from "@libsql/client"
import { createMigratedDb, tempDir } from "../backup/test-support"
import { fileUrl } from "../backup/paths"
import { resetTwoFactorInFile } from "./reset"

vi.setConfig({ testTimeout: 30_000 })

describe("resetTwoFactorInFile", () => {
  it("clears one person's two-factor and nothing else", async () => {
    const file = path.join(await tempDir("hc-reset-"), "t.db")
    await createMigratedDb(file)
    const c = createClient({ url: fileUrl(file) })
    for (const id of ["a", "b"]) {
      await c.execute({ sql: `INSERT INTO "User" (id, name, email, passwordHash, role) VALUES (?, ?, ?, 'hash', 'ADMIN')`, args: [id, id, `${id}@X.com`] })
      await c.execute({ sql: `INSERT INTO "TwoFactor" (userId, totpSecretEnc, emailEnabled, updatedAt) VALUES (?, 'x', 1, CURRENT_TIMESTAMP)`, args: [id] })
      await c.execute({ sql: `INSERT INTO "RecoveryCode" (id, userId, codeHash) VALUES (?, ?, 'h')`, args: [id, id] })
      await c.execute({ sql: `INSERT INTO "SignInTicket" (id, userId, tokenHash, sessionVersion, expiresAt) VALUES (?, ?, ?, 0, CURRENT_TIMESTAMP)`, args: [id, id, id] })
      await c.execute({ sql: `INSERT INTO "UserBrowser" (id, userId, tokenHash, rememberedAt) VALUES (?, ?, 'h', CURRENT_TIMESTAMP)`, args: [id, id] })
    }
    expect(await resetTwoFactorInFile(file, "nobody@x.com")).toBe("no-user")
    expect(await resetTwoFactorInFile(file, " A@x.com ")).toBe("reset")
    expect(await resetTwoFactorInFile(file, "a@x.com")).toBe("nothing-set")
    for (const t of ["TwoFactor", "RecoveryCode", "SignInTicket"]) {
      expect((await c.execute(`SELECT userId FROM "${t}"`)).rows.map((r) => r.userId)).toEqual(["b"])
    }
    const browsers = (await c.execute(`SELECT userId, rememberedAt IS NOT NULL AS r FROM "UserBrowser" ORDER BY userId`)).rows
    expect(browsers.map((r) => [r.userId, Number(r.r)])).toEqual([["a", 0], ["b", 1]])
    expect((await c.execute(`SELECT passwordHash FROM "User" WHERE id = 'a'`)).rows[0].passwordHash).toBe("hash")
    c.close()
  })
})
