import NextAuth, { CredentialsSignin, type Session } from "next-auth"
import { cookies } from "next/headers"
import Credentials from "next-auth/providers/credentials"
import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { storedEmail } from "@/lib/user-email-server"
import { verifyLogin } from "@/lib/auth-credentials"
import { refreshClaims, withoutPendingSteps } from "@/lib/auth-session"
import { BROWSER_COOKIE, BROWSER_MAX_AGE_DAYS, readBrowserToken, readTicketToken, TICKET_COOKIE } from "@/lib/known-browser"
import { isRememberedHere, knownBrowser, markBrowserKnown } from "@/lib/known-browser-server"
import { clientIp, createLoginThrottle } from "@/lib/login-throttle"
import { afterPassword, checkCode, TICKET_MINUTES, type CodeMethod, type CodeResult } from "@/lib/two-factor/challenge"
import { challengeDeps } from "@/lib/two-factor/challenge-server"
import { mustSetUp } from "@/lib/two-factor/policy"
import { loadSignInSettings } from "@/lib/two-factor/state-server"

// One throttle per process, kept on globalThis because route handlers and
// server actions can each load their own copy of this module.
const g = globalThis as unknown as { __hcLoginThrottle?: ReturnType<typeof createLoginThrottle> }
const throttle = (g.__hcLoginThrottle ??= createLoginThrottle())

/** Shown on the login page as "too many attempts" rather than "wrong password". */
export class TooManyAttempts extends CredentialsSignin {
  code = "rate_limited"
}

/** The password was right, but this account needs a code too. Not a session: only a ticket was issued. */
export class CodeNeeded extends CredentialsSignin {
  code = "two_factor"
}

/** "code_wrong_3", "code_expired", "code_paused" or "code_unavailable", for the code page to explain. */
export class CodeRefused extends CredentialsSignin {
  constructor(result: Exclude<CodeResult, { status: "ok" }>) {
    super()
    this.code = result.status === "wrong" ? `code_wrong_${result.left}` : `code_${result.status}`
  }
}

const CODE_METHODS: readonly unknown[] = ["app", "email", "recovery"] satisfies CodeMethod[]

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

        const remembered = await isRememberedHere(result.user.id, readBrowserToken(request.headers.get("cookie")))
        const next = await afterPassword(result.user, remembered, challengeDeps())
        if (next.status === "code") {
          ;(await cookies()).set(TICKET_COOKIE, next.ticket, cookieOptions(request, TICKET_MINUTES * 60))
          throw new CodeNeeded()
        }
        await rememberBrowser(result.user.id, request)
        return result.user
      },
    }),
    // The second half of a protected sign-in: the ticket from above plus a code.
    Credentials({
      id: "two-factor",
      credentials: { method: {}, code: {}, remember: {} },
      async authorize(credentials, request) {
        const { method, code, remember } = credentials
        if (!CODE_METHODS.includes(method)) return null
        const ticket = readTicketToken(request.headers.get("cookie"))
        const result = await checkCode({ ticket, method: method as CodeMethod, code }, challengeDeps())
        if (result.status !== "ok") throw new CodeRefused(result)
        ;(await cookies()).delete(TICKET_COOKIE)
        await rememberBrowser(result.user.id, request, remember === "on")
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
  },
  pages: {
    signIn: "/login",
  },
  session: { strategy: "jwt" },
  trustHost: true,
})

function cookieOptions(request: Request, maxAge: number) {
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() || new URL(request.url).protocol.replace(":", "")
  return { httpOnly: true, sameSite: "lax", path: "/", secure: proto === "https", maxAge } as const
}

/** Sets the known-browser cookie. Only a convenience, so a failure is logged and never stops the sign-in. */
async function rememberBrowser(userId: string, request: Request, remember?: boolean) {
  try {
    const token = await markBrowserKnown(userId, readBrowserToken(request.headers.get("cookie")), request.headers.get("user-agent"), remember)
    ;(await cookies()).set(BROWSER_COOKIE, token, cookieOptions(request, BROWSER_MAX_AGE_DAYS * 86_400))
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
