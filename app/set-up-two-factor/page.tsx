import { redirect } from "next/navigation"
import { authWithPendingSteps, signOut } from "@/auth"
import { Button } from "@/components/ui/button"
import { TwoFactorCard } from "@/components/settings/sign-in/two-factor-card"
import { prisma } from "@/lib/prisma"
import { mailReady } from "@/lib/two-factor/challenge-server"
import { loadTwoFactorState } from "@/lib/two-factor/state-server"

async function leave() {
  "use server"
  await signOut({ redirectTo: "/login" })
}

/** Where proxy.ts sends someone the household requires two-factor of, until they have a method. */
export default async function SetUpTwoFactorPage() {
  const session = await authWithPendingSteps()
  if (!session) redirect("/login")
  if (session.user.mustResetPassword || !session.user.mustSetUpTwoFactor) redirect("/")
  const [state, ready, user] = await Promise.all([
    loadTwoFactorState(session.user.id),
    mailReady(),
    prisma.user.findUniqueOrThrow({ where: { id: session.user.id }, select: { email: true } }),
  ])

  return (
    <div className="min-h-svh flex items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Set up two-factor</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            This household asks for a code as well as a password. It takes a minute, and then you can carry on.
          </p>
        </div>
        <TwoFactorCard state={state} email={user.email} mailReady={ready} settingUp />
        <form action={leave} className="text-center">
          <Button type="submit" variant="ghost" size="sm">Sign out</Button>
        </form>
      </div>
    </div>
  )
}
