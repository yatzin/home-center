import { z } from "zod"
import { normalizeEmail } from "./email-address"
import { isDefaultPassword } from "./install/default-password"
import type { LoginThrottle } from "./login-throttle"

// The sign-in check behind auth.ts, kept free of next-auth and Prisma so it can
// be tested directly.

// A real bcrypt hash (cost 12) of a random throwaway password. Compared against
// when the email has no account, so a miss costs the same time as a hit and the
// response time doesn't reveal which emails exist.
export const DUMMY_HASH = "$2b$12$I4l81dK9g6xVwxZitRgRJOw1WG7cXUr9MKBJPh2llx04BxtSWH7AC"

type StoredUser = {
  id: string
  name: string | null
  email: string
  role: string
  mustResetPassword: boolean
  sessionVersion: number
  passwordHash: string
}

export type SignedInUser = Omit<StoredUser, "passwordHash">

export type LoginDeps = {
  findUser(email: string): Promise<StoredUser | null>
  compare(password: string, hash: string): Promise<boolean>
  /** Flags the account so nothing else opens until a new password is chosen. */
  requirePasswordChange(userId: string): Promise<void>
  /** An identifier for this browser when the user has signed in on it before, else null. */
  knownBrowser(userId: string): Promise<string | null>
  throttle: LoginThrottle
}

export type LoginResult = { status: "ok"; user: SignedInUser } | { status: "invalid" } | { status: "throttled" }

const credentialsSchema = z.object({ email: z.string().min(1), password: z.string().min(1) })

export async function verifyLogin(input: unknown, ip: string, deps: LoginDeps): Promise<LoginResult> {
  const parsed = credentialsSchema.safeParse(input)
  if (!parsed.success) return { status: "invalid" }
  const email = normalizeEmail(parsed.data.email)
  const { password } = parsed.data

  const user = await deps.findUser(email)
  const browser = (user && (await deps.knownBrowser(user.id))) ?? undefined
  if (deps.throttle.isBlocked(email, ip, browser)) return { status: "throttled" }
  // Counted before the slow password check, so many guesses sent at once can't all
  // get past the limit. Taken back below when the password is right.
  deps.throttle.recordFailure(email, ip, browser)

  const valid = await deps.compare(password, user?.passwordHash ?? DUMMY_HASH)
  if (!user || !valid) return { status: "invalid" }

  deps.throttle.undoFailure(email, ip, browser)
  deps.throttle.recordSuccess(email, browser)
  // Catches installs set up before the default password forced a change.
  const onDefault = isDefaultPassword(password)
  if (onDefault && !user.mustResetPassword) await deps.requirePasswordChange(user.id)
  return {
    status: "ok",
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      mustResetPassword: user.mustResetPassword || onDefault,
      sessionVersion: user.sessionVersion,
    },
  }
}
