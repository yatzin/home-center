import { cookies } from "next/headers"
import { BROWSER_COOKIE, BROWSER_MAX_AGE_DAYS, readBrowserToken } from "@/lib/known-browser"
import { markBrowserKnown } from "@/lib/known-browser-server"

export function cookieOptions(request: Request, maxAge: number) {
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() || new URL(request.url).protocol.replace(":", "")
  return { httpOnly: true, sameSite: "lax", path: "/", secure: proto === "https", maxAge } as const
}

/** Sets the known-browser cookie. Only a convenience, so a failure is logged and never stops the sign-in. */
export async function rememberBrowser(userId: string, request: Request, remember?: boolean) {
  try {
    const token = await markBrowserKnown(userId, readBrowserToken(request.headers.get("cookie")), request.headers.get("user-agent"), remember)
    ;(await cookies()).set(BROWSER_COOKIE, token, cookieOptions(request, BROWSER_MAX_AGE_DAYS * 86_400))
  } catch (error) {
    console.error("[auth] could not mark this browser as known:", error instanceof Error ? error.message : error)
  }
}
