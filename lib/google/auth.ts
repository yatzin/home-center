import NextAuth, { customFetch } from "next-auth"
import Google from "next-auth/providers/google"
import { cookies, headers } from "next/headers"
import { NextRequest } from "next/server"
import { auth } from "@/auth"
import { sessionCallbacks } from "@/lib/auth-claims-server"
import { rememberBrowser } from "@/lib/auth-cookies"
import { prisma } from "@/lib/prisma"
import { connectGoogle, userForGoogle } from "./connect-server"
import { INTENT_COOKIE, INTENT_MINUTES, openIntent, sealIntent, type GoogleIntent } from "./intent"
import { loginPath, settingsPath, type GoogleResult } from "./results"
import { loadGoogleSettings, recordGoogleTest, type GoogleSettings } from "./settings-server"

// Google has its own Auth.js instance, made per request from the saved settings. The
// main one in auth.ts never learns about Google, so passwords and ordinary page loads
// don't depend on any of this. Both make the same session cookie.

type SignInWith = (google: { id: string; email: string }) => Promise<boolean>

function googleAuth({ clientId, clientSecret }: GoogleSettings, signInWith: SignInWith, onError: (r: GoogleResult) => void) {
  return NextAuth({
    providers: [
      Google({
        clientId: clientId!,
        clientSecret: clientSecret!,
        checks: ["pkce", "state"],
        // Always asks which account, or a shared computer would pick whoever used Google last.
        authorization: { params: { scope: "openid email profile", prompt: "select_account" } },
        [customFetch]: (input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }),
      }),
    ],
    callbacks: {
      // A string sends them there without a session. Where exactly is decided in googleCallback.
      signIn: async ({ profile }) => {
        const id = profile?.sub
        if (typeof id !== "string" || !id) return false
        return (await signInWith({ id, email: profile?.email ?? "" })) || "/"
      },
      jwt: async (params) => {
        if (!params.account) return sessionCallbacks.jwt(params)
        // Google's name, email and ID are replaced by our own person's.
        const user = await userForGoogle(params.account.providerAccountId)
        return user && sessionCallbacks.jwt({ ...params, user, token: { sub: user.id, name: user.name, email: user.email } })
      },
      session: sessionCallbacks.session,
    },
    logger: {
      error(error) {
        const { result, detail } = explain(error)
        // Names only: the errors themselves can hold codes and tokens.
        console.error(`[google] ${result}: ${detail}`)
        onError(result)
      },
      warn() {},
      debug() {},
    },
    pages: { signIn: "/login", error: "/login" },
    session: { strategy: "jwt" },
    basePath: "/api/auth",
    trustHost: true,
  })
}

/** Finds the reason in an Auth.js error, which can be several causes deep. */
function explain(error: unknown): { result: GoogleResult; detail: string } {
  const names: string[] = []
  const codes: string[] = []
  const visit = (e: unknown, depth = 0) => {
    if (!e || typeof e !== "object" || depth > 6) return
    const { type, name, message, error: code, err, cause } = e as { type?: unknown; name?: unknown; message?: unknown; error?: unknown; err?: unknown; cause?: unknown }
    // Auth.js errors carry a `type`; the production build shortens their class names.
    if (message === "fetch failed") names.push("FetchFailed")
    else if (typeof (type ?? name) === "string") names.push(String(type ?? name))
    if (typeof code === "string" && /^[a-z_]{1,40}$/.test(code)) codes.push(code)
    visit(err, depth + 1)
    visit(cause, depth + 1)
  }
  visit(error)
  const result =
    codes.some((c) => c === "invalid_client" || c === "unauthorized_client") ? "bad-client"
    : names.some((n) => n === "FetchFailed" || n === "TimeoutError") ? "unreachable"
    : names.includes("InvalidCheck") ? "expired"
    : "failed"
  return { result, detail: [...new Set([...names, ...codes])].join(", ") }
}

/** The address in the browser's address bar, as far as the server can tell. */
export function openedAt(h: Headers): string {
  const first = (name: string) => h.get(name)?.split(",")[0].trim()
  return `${first("x-forwarded-proto") || "http"}://${first("x-forwarded-host") || first("host") || ""}`
}

/** A test runs before the setup counts as tested, or is even turned on. */
const ready = (s: GoogleSettings, purpose: GoogleIntent["purpose"]) => (purpose === "test" ? s.blocks.every((b) => b === "not-tested") : s.available)

/** Begins a trip to Google. The caller checks who is asking, and sends the browser to `url`. */
export async function startGoogle(want: { purpose: "sign-in" } | { purpose: "test" | "connect"; userId: string }): Promise<{ url: string } | { problem: GoogleResult }> {
  const settings = await loadGoogleSettings(openedAt(await headers()))
  if (!ready(settings, want.purpose)) return { problem: "unavailable" }

  let intent: GoogleIntent = { purpose: "sign-in" }
  if (want.purpose !== "sign-in") {
    const { sessionVersion } = await prisma.user.findUniqueOrThrow({ where: { id: want.userId }, select: { sessionVersion: true } })
    intent = { ...want, sessionVersion, fingerprint: settings.fingerprint! }
  }

  let problem: GoogleResult = "failed"
  const url = String(await googleAuth(settings, async () => false, (r) => (problem = r)).signIn("google", { redirect: false, redirectTo: "/" }))
  const state = URL.canParse(url) ? new URL(url).searchParams.get("state") : null
  if (!state) return { problem }
  ;(await cookies()).set(INTENT_COOKIE, sealIntent(intent, state, new Date()), {
    httpOnly: true, sameSite: "lax", path: "/", secure: settings.origin!.startsWith("https:"), maxAge: INTENT_MINUTES * 60,
  })
  return { url }
}

/** Where Google sends people back to. Always answers with a redirect inside HomeCenter. */
export async function googleCallback(req: NextRequest): Promise<Response> {
  const intent = openIntent(req.cookies.get(INTENT_COOKIE)?.value ?? null, req.nextUrl.searchParams.get("state"), new Date())
  const settings = await loadGoogleSettings()

  let result = "failed" as GoogleResult | "signed-in"
  let response: Response | null = null
  if (!intent) result = "expired"
  else if (req.nextUrl.searchParams.get("error") === "access_denied") result = "cancelled"
  else if (!ready(settings, intent.purpose)) result = "unavailable"
  else {
    const google = googleAuth(settings, async (who) => {
      result = await finish(intent, who, req)
      return result === "signed-in"
    }, (r) => (result = r))
    // Behind a proxy the request may name an internal address, but Google must see the public one again.
    response = await google.handlers.GET(new NextRequest(new URL(req.nextUrl.pathname + req.nextUrl.search, settings.origin!), { headers: req.headers }))
  }

  const h = new Headers({ "Cache-Control": "no-store" })
  h.set("Location", result === "signed-in" ? "/" : intent?.purpose !== "sign-in" && (await auth()) ? settingsPath(result) : loginPath(result))
  for (const cookie of response?.headers.getSetCookie() ?? []) h.append("Set-Cookie", cookie)
  // An older tab coming back leaves the newer tab's trip alone.
  if (intent) h.append("Set-Cookie", `${INTENT_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`)
  return new Response(null, { status: 303, headers: h })
}

/** Google has confirmed who this is. Does what the intent says, checking everything again. */
async function finish(intent: GoogleIntent, who: { id: string; email: string }, req: Request): Promise<GoogleResult | "signed-in"> {
  const settings = await loadGoogleSettings()
  if (!ready(settings, intent.purpose)) return "unavailable"

  if (intent.purpose === "sign-in") {
    const user = await userForGoogle(who.id)
    if (!user) return "not-connected"
    await rememberBrowser(user.id, req)
    return "signed-in"
  }

  // The same person, still signed in, with nothing about their password changed since they started.
  const session = await auth()
  const user = session && (await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, role: true, sessionVersion: true } }))
  if (!user || user.id !== intent.userId || user.sessionVersion !== intent.sessionVersion) return "expired"

  if (intent.purpose === "connect") return connectGoogle(user.id, who, intent.sessionVersion)
  if (user.role !== "ADMIN") return "expired"
  return (await recordGoogleTest(intent.fingerprint)) ? "tested" : "unavailable"
}
