// Runs after a staged restore is applied and before `prisma migrate deploy` creates
// the database, so a missing file still means a new install. Never prints the secret.
import { config } from "dotenv"
import { existsSync } from "node:fs"
import { dbPathFromUrl } from "../lib/backup/paths"
import { secretBootDecision, secretState } from "../lib/install/secret-check"

// The same files, in the same order, as the app reads them. With only `.env`, an install
// that keeps its settings in `.env.local` looks like a new one and is stopped.
const mode = process.env.npm_lifecycle_event === "predev" ? "development" : "production"
config({ path: [`.env.${mode}.local`, ".env.local", `.env.${mode}`, ".env"], quiet: true })

const databaseExists = process.env.DATABASE_URL ? existsSync(dbPathFromUrl(process.env.DATABASE_URL)) : false
const { exitCode, lines } = secretBootDecision(secretState(process.env.AUTH_SECRET, process.env.NEXTAUTH_SECRET), databaseExists)
for (const line of lines) console.error(line)
process.exit(exitCode)
