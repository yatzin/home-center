import { DEFAULT_PASSWORD, isDefaultPassword } from "./default-password"

// Relative imports only: prisma/seed.ts runs this with tsx in the production image.

/** The first admin account, from the environment. A blank value counts as not set. */
export function adminSeed(env: Record<string, string | undefined>) {
  const password = env.ADMIN_PASSWORD?.trim() ? env.ADMIN_PASSWORD : DEFAULT_PASSWORD
  return {
    name: env.ADMIN_NAME?.trim() || "Admin",
    email: (env.ADMIN_EMAIL?.trim() || "admin@localhost").toLowerCase(),
    password,
    // Also when it was set to the default on purpose: older sample compose files did that.
    mustResetPassword: isDefaultPassword(password),
  }
}
