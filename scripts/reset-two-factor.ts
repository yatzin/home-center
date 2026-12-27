// npm run two-factor:reset -- you@example.com
// Turns two-factor off for one person who can't get in. They then sign in with just their password.
// In Docker: docker compose exec --user nextjs homecenter npm run two-factor:reset -- you@example.com
import "dotenv/config"
import { existsSync } from "node:fs"
import { dbPathFromUrl } from "../lib/backup/paths"
import { resetTwoFactorInFile } from "../lib/two-factor/reset"

async function main() {
  const email = process.argv[2]
  if (!email) throw new Error("Usage: npm run two-factor:reset -- you@example.com")
  const file = dbPathFromUrl(process.env.DATABASE_URL)
  if (!existsSync(file)) throw new Error(`No database at ${file}`)
  const result = await resetTwoFactorInFile(file, email)
  if (result === "no-user") throw new Error(`No account uses ${email}.`)
  console.log(result === "reset" ? `Two-factor is off for ${email}. Sign in with the password, then set it up again in Settings → Sign-in.` : `${email} didn't have two-factor on. Nothing needed changing.`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
