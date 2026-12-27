// For when the only admin can't get in. Works on the database file directly, so it
// needs nothing from the app. Relative imports only: it runs with tsx in the image.
import { openDb } from "../backup/snapshot"

/** Turns two-factor off for one person. Their password is not touched. */
export async function resetTwoFactorInFile(dbPath: string, email: string): Promise<"reset" | "nothing-set" | "no-user"> {
  const c = openDb(dbPath)
  try {
    const user = (await c.execute({ sql: `SELECT id FROM "User" WHERE lower(email) = ?`, args: [email.trim().toLowerCase()] })).rows[0]
    if (!user) return "no-user"
    const args = [user.id as string]
    const had = (await c.execute({ sql: `SELECT 1 FROM "TwoFactor" WHERE userId = ? AND (totpSecretEnc IS NOT NULL OR emailEnabled = 1)`, args })).rows.length > 0
    await c.batch(
      [
        ...["TwoFactor", "RecoveryCode", "SignInTicket", "EmailCode"].map((table) => ({ sql: `DELETE FROM "${table}" WHERE userId = ?`, args })),
        { sql: `UPDATE "UserBrowser" SET rememberedAt = NULL WHERE userId = ?`, args },
      ],
      "write",
    )
    return had ? "reset" : "nothing-set"
  } finally {
    c.close()
  }
}
