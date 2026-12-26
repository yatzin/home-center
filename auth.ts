import NextAuth, { CredentialsSignin, type Session } from "next-auth"
import { cookies } from "next/headers"
import Credentials from "next-auth/providers/credentials"
import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { storedEmail } from "@/lib/user-email-server"
import { verifyLogin } from "@/lib/auth-credentials"
import { refreshClaims, withoutPendingSteps } from "@/lib/auth-session"
import { BROWSER_COOKIE, BROWSER_MAX_AGE_DAYS, readBrowserToken } from "@/lib/known-browser"
import { knownBrowser, markBrowserKnown } from "@/lib/known-browser-server"
import { clientIp, createLoginThrottle } from "@/lib/login-throttle"

// One throttle per process, kept on globalThis because route handlers and
// server actions can each load their own copy of this module.
const g = globalThis as unknown as { __hcLoginThrottle?: ReturnType<typeof createLoginThrottle> }
const throttle = (g.__hcLoginThrottle ??= createLoginThrottle())

/** Shown on the login page as "too many attempts" rather than "wrong password". */
export class TooManyAttempts extends CredentialsSignin {
  code = "rate_limited"
}

const nextAuth = NextAuth({
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, request) {
        const result = await verifyLogin(credentials, clientIp(request.headers), {
          findUser: async (email) => prisma.user.findUnique({ where: { email: await storedEmail(email) } }),
          compare: (password, hash) => bcrypt.compare(password, hash),
          requirePasswordChange: async (id) => void (await prisma.user.update({ where: { id }, data: { mustResetPassword: true } })),
          knownBrowser: (id) => knownBrowser(id, readBrowserToken(request.headers.get("cookie"))),
          throttle,
        })
        if (result.status === "throttled") throw new TooManyAttempts()
        if (result.status !== "ok") return null
        await rememberBrowser(result.user.id, request)
        return result.user
      },
    }),
  ],
  callbacks: {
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
      const account = await prisma.user.findUnique({
        where: { id: token.id },
        select: { role: true, mustResetPassword: true, sessionVersion: true },
      })
      return refreshClaims(token as typeof token & { sessionVersion?: number }, account)
    },
    session({ session, token }) {
      session.user.id = token.id as string
      session.user.role = token.role as string
      session.user.mustResetPassword = token.mustResetPassword as boolean
      return session
    },
  },
  pages: {
    signIn: "/login",
  },
  session: { strategy: "jwt" },
  trustHost: true,
})

/** Sets the known-browser cookie. Only a convenience, so a failure is logged and never stops the sign-in. */
async function rememberBrowser(userId: string, request: Request) {
  try {
    const token = await markBrowserKnown(userId, readBrowserToken(request.headers.get("cookie")), request.headers.get("user-agent"))
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() || new URL(request.url).protocol.replace(":", "")
    ;(await cookies()).set(BROWSER_COOKIE, token, {
      httpOnly: true, sameSite: "lax", path: "/", secure: proto === "https", maxAge: BROWSER_MAX_AGE_DAYS * 86_400,
    })
  } catch (error) {
    console.error("[auth] could not mark this browser as known:", error instanceof Error ? error.message : error)
  }
}

export const { handlers, signIn, signOut } = nextAuth

/** Includes sessions that still owe a forced step. Only for proxy.ts and the pages that complete one. */
export const authWithPendingSteps = nextAuth.auth

/** The signed-in user, or null. Pages, actions and routes all use this one. */
export async function auth(): Promise<Session | null> {
  return withoutPendingSteps(await nextAuth.auth())
}
