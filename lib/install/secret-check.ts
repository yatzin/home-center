import { createHash } from "node:crypto"

// AUTH_SECRET signs sessions and encrypts stored passwords, so it must be private.
// Relative imports only: scripts/check-secret.ts runs this with tsx before the app starts.

export type SecretState = "ok" | "missing" | "public"

/** SHA-256 of the one value docker-compose.yml once shipped with, which people may have deployed unchanged. */
const PUBLIC_SECRET_SHA256 = "5a7bce3cf249abdd5247c5cf897fd394aa6723fa1a2aec13f5f1b8d9924347a2"

export function secretState(secret: string | undefined): SecretState {
  const value = secret?.trim()
  if (!value) return "missing"
  return createHash("sha256").update(value).digest("hex") === PUBLIC_SECRET_SHA256 ? "public" : "ok"
}

const HOW = "Generate your own with `openssl rand -base64 32`, set it as AUTH_SECRET, then recreate the container with `docker compose up -d` (a plain restart keeps the old value)."

/** A new install must not start on a bad secret. An existing one always starts: an update must never lock a household out. */
export function secretBootDecision(state: SecretState, databaseExists: boolean): { exitCode: 0 | 1; lines: string[] } {
  if (state === "ok") return { exitCode: 0, lines: [] }
  if (!databaseExists) {
    const why = state === "missing" ? "AUTH_SECRET is not set." : "AUTH_SECRET is a value that was published online, so anyone could use it."
    return { exitCode: 1, lines: [`[setup] HomeCenter did not start: ${why}`, `[setup] ${HOW}`] }
  }
  if (state === "missing") {
    return { exitCode: 0, lines: ["[setup] AUTH_SECRET is not set, so nobody can sign in. If you had one before, put the same value back.", `[setup] Otherwise: ${HOW}`] }
  }
  return {
    exitCode: 0,
    lines: [
      "[setup] WARNING: AUTH_SECRET is a value that was published online. Sign in as an admin and follow the steps in the red banner before changing it.",
      "[setup] You will need a new value: openssl rand -base64 32",
    ],
  }
}
