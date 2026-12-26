import { signIn } from "@/auth"
import { CredentialsSignin } from "next-auth"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import Link from "next/link"
import { ShieldCheck } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { TICKET_COOKIE } from "@/lib/known-browser"
import { sendSignInCode, type CodeMethod } from "@/lib/two-factor/challenge"
import { challengeDeps, loadTicketView } from "@/lib/two-factor/challenge-server"

const ticketCookie = async () => (await cookies()).get(TICKET_COOKIE)?.value ?? null
const asMethod = (v: unknown): CodeMethod => (v === "email" || v === "recovery" ? v : "app")

async function verify(formData: FormData) {
  "use server"
  const method = asMethod(formData.get("method"))
  try {
    await signIn("two-factor", {
      method,
      code: String(formData.get("code") ?? ""),
      remember: formData.get("remember") === "on" ? "on" : "",
      redirectTo: "/",
    })
  } catch (error) {
    if (error instanceof CredentialsSignin) {
      if (error.code === "code_expired") redirect("/login?error=code_expired")
      redirect(`/login/code?method=${method}&error=${error.code}`)
    }
    throw error
  }
}

async function emailCode() {
  "use server"
  const result = await sendSignInCode(await ticketCookie(), challengeDeps())
  if (result === "expired") redirect("/login?error=code_expired")
  redirect(`/login/code?method=email${result === "sent" ? "&sent=1" : `&error=email_${result}`}`)
}

function errorText(error: string | undefined): string | null {
  if (!error) return null
  const left = /^code_wrong_(\d)$/.exec(error)?.[1]
  if (left) return `That code isn't right. ${left} ${left === "1" ? "try" : "tries"} left. If you use an authenticator app, check that your phone's clock is set automatically.`
  if (error === "code_paused") return "Too many wrong codes. Wait 15 minutes, then try again."
  if (error === "email_limited") return "Too many codes were emailed in the last hour. Use the last one, another method or a recovery code."
  if (error === "email_unavailable") return "HomeCenter can't send email right now. Use another method or a recovery code, or ask an admin to reset your two-factor."
  return "That method can't be used right now. Use another method or a recovery code, or ask an admin to reset your two-factor."
}

export default async function CodePage({ searchParams }: { searchParams: Promise<{ method?: string; error?: string; sent?: string }> }) {
  const params = await searchParams
  const view = await loadTicketView(await ticketCookie())
  if (!view) redirect("/login")

  const wanted = params.method ? asMethod(params.method) : view.app ? "app" : "email"
  const method: CodeMethod = wanted === "recovery" ? "recovery" : wanted === "email" && view.email ? "email" : view.app ? "app" : "email"
  const error = errorText(params.error)
  const intro = {
    app: "Enter the 6-digit code from your authenticator app.",
    email: view.emailSent ? `Enter the 6-digit code sent to ${view.maskedEmail}.` : `We'll email a 6-digit code to ${view.maskedEmail}.`,
    recovery: "Enter one of the recovery codes you saved. Each works once.",
  }[method]
  const link = "text-sm text-muted-foreground hover:underline"

  return (
    <div className="min-h-svh flex items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Confirm it&apos;s you</h1>
        </div>

        <Card>
          <CardHeader className="pb-4">
            <CardTitle className="text-base">{method === "recovery" ? "Recovery code" : "Sign-in code"}</CardTitle>
            <CardDescription>{intro}</CardDescription>
            {error && <CardDescription role="alert" className="text-destructive">{error}</CardDescription>}
            {!error && params.sent && <CardDescription className="text-emerald-700 dark:text-emerald-400">Code sent. It can take a minute to arrive.</CardDescription>}
          </CardHeader>
          <CardContent className="space-y-4">
            {(method !== "email" || view.emailSent) && (
              <form action={verify} className="space-y-4">
                <input type="hidden" name="method" value={method} />
                <div className="space-y-1.5">
                  {method === "recovery" ? (
                    <Label htmlFor="code" help="auth.recovery-code">Recovery code</Label>
                  ) : (
                    <Label htmlFor="code" help="auth.sign-in-code">Code</Label>
                  )}
                  <Input
                    // A new field per method, so a half-typed code doesn't carry over.
                    key={method}
                    id="code"
                    name="code"
                    autoComplete={method === "recovery" ? "off" : "one-time-code"}
                    inputMode={method === "recovery" ? "text" : "numeric"}
                    autoFocus
                    required
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="remember" className="h-4 w-4 accent-primary" />
                  Remember this computer
                </label>
                <Button type="submit" className="w-full">Continue</Button>
              </form>
            )}
            <div className="flex flex-col items-center gap-2">
              {view.email && (
                <form action={emailCode}>
                  <button type="submit" className={link}>
                    {method !== "email" ? "Email me a code instead" : view.emailSent ? "Send a new code" : "Email me a code"}
                  </button>
                </form>
              )}
              {view.app && method !== "app" && <Link href="/login/code?method=app" className={link}>Use my authenticator app</Link>}
              {method !== "recovery" && <Link href="/login/code?method=recovery" className={link}>Use a recovery code</Link>}
              <Link href="/login" className={link}>Start again</Link>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
