"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import type { TwoFactorState } from "@/lib/two-factor/state-server"
import { TwoFactorDialog, type TwoFactorTask } from "./two-factor-dialog"

type Props = {
  state: TwoFactorState
  email: string
  mailReady: boolean
  /** An admin whose backups carry no secrets. */
  backupsUnprotected?: boolean
  /** On the setup page: only turning a method on, then on to the app. */
  settingUp?: boolean
}

const note = "rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm"

export function TwoFactorCard({ state, email, mailReady, backupsUnprotected, settingUp }: Props) {
  const router = useRouter()
  const [task, setTask] = useState<TwoFactorTask | null>(null)
  const on = state.app !== "off" || state.email

  function closed(changed: boolean) {
    setTask(null)
    if (!changed) return
    if (settingUp) router.replace("/")
    else router.refresh()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Two-factor</CardTitle>
        <CardDescription>
          {settingUp ? "Pick one. You can add the other later in Settings." : "Ask for a code as well as your password. This is only for your own account, and it's optional unless an admin requires it."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="divide-y rounded-lg border">
          <Method
            title="Authenticator app"
            text="A code from an app on your phone. Works without email."
            status={state.app === "on" ? "On" : state.app === "unreadable" ? "Needs setting up again" : null}
          >
            {state.app === "on" ? (
              !settingUp && <Button variant="ghost" size="sm" onClick={() => setTask("app-off")}>Turn off</Button>
            ) : (
              <Button size="sm" onClick={() => setTask("app-on")}>Set up</Button>
            )}
          </Method>
          <Method
            title="Email codes"
            text={mailReady ? `A code sent to ${email}.` : state.email ? "HomeCenter can't send email right now, so these don't arrive." : "Needs a mail server, which an admin sets up in Settings."}
            status={state.email ? "On" : null}
          >
            {state.email ? (
              !settingUp && <Button variant="ghost" size="sm" onClick={() => setTask("email-off")}>Turn off</Button>
            ) : (
              <Button size="sm" variant="outline" disabled={!mailReady} onClick={() => setTask("email-on")}>Turn on</Button>
            )}
          </Method>
          {on && !settingUp && (
            <Method title="Recovery codes" text={`${state.recoveryLeft} of 10 left. For when you can't get a code any other way.`} status={null}>
              <Button variant="ghost" size="sm" onClick={() => setTask("recovery")}>Make new ones</Button>
            </Method>
          )}
        </ul>
        {state.app === "unreadable" && <p className={note}>Your authenticator setup can&apos;t be read, usually because AUTH_SECRET changed. Set it up again.</p>}
        {state.app === "on" && state.email && (
          <p className="text-sm text-muted-foreground">Your account is only as strong as your email, because either one works. For the strictest setup, use only the app.</p>
        )}
        {backupsUnprotected && (
          <p className={note}>
            Your backups aren&apos;t protected, so they won&apos;t carry authenticator setups to a server with a different AUTH_SECRET.{" "}
            <Link href="/settings?tab=data" className="underline underline-offset-2">Data &amp; backups</Link>
          </p>
        )}
      </CardContent>
      {task && <TwoFactorDialog task={task} email={email} onClose={closed} />}
    </Card>
  )
}

function Method({ title, text, status, children }: { title: string; text: string; status: string | null; children: React.ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">
          {title}
          {status && <Badge variant={status === "On" ? "secondary" : "outline"} className="ml-2 text-xs">{status}</Badge>}
        </p>
        <p className="break-words text-xs text-muted-foreground">{text}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </li>
  )
}
