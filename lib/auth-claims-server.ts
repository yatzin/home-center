import type { NextAuthConfig } from "next-auth"
import { prisma } from "@/lib/prisma"
import { refreshClaims } from "@/lib/auth-session"
import { mustSetUp } from "@/lib/two-factor/policy"
import { loadSignInSettings } from "@/lib/two-factor/state-server"

// Shared by auth.ts and lib/google/auth.ts, so a session means the same thing however someone signed in.
export const sessionCallbacks = {
  // Runs on every session read, not only at sign-in: the account is re-read
  // so a role change, a deleted account or a revoked session (password
  // change, admin reset) takes effect on the next request. Returning null
  // ends the session.
  async jwt({ token, user }) {
    if (user) {
      token.id = user.id
      token.sessionVersion = (user as { sessionVersion: number }).sessionVersion
    }
    if (typeof token.id !== "string") return null
    const [account, settings] = await Promise.all([
      prisma.user.findUnique({
        where: { id: token.id },
        select: { role: true, mustResetPassword: true, sessionVersion: true, twoFactor: { select: { totpSecretEnc: true, emailEnabled: true } } },
      }),
      loadSignInSettings(),
    ])
    const claims = refreshClaims(token as typeof token & { sessionVersion?: number }, account)
    if (!claims || !account) return null
    const hasMethod = !!account.twoFactor?.totpSecretEnc || !!account.twoFactor?.emailEnabled
    return { ...claims, mustSetUpTwoFactor: mustSetUp(settings.requireTwoFactor, account.role, hasMethod) }
  },
  session({ session, token }) {
    session.user.id = token.id as string
    session.user.role = token.role as string
    session.user.mustResetPassword = token.mustResetPassword as boolean
    session.user.mustSetUpTwoFactor = token.mustSetUpTwoFactor as boolean
    return session
  },
} satisfies NextAuthConfig["callbacks"]
