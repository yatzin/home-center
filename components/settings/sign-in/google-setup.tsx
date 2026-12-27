"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { saveGoogleSettings, switchGoogle, testGoogle } from "@/lib/actions/google"
import { BLOCK_TEXT } from "@/lib/google/blocks"
import type { GoogleSettingsView } from "@/lib/google/settings-server"
import { GoogleGuide } from "./google-guide"

const note = "rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm"
const ADDRESS_PROBLEMS = ["missing", "http", "ip", "single-word", "local-name"]

/** Admin only: getting Google sign-in ready, proving it works, and turning it on. */
export function GoogleSetup({ view, backupsUnprotected }: { view: GoogleSettingsView; backupsUnprotected: boolean }) {
  const router = useRouter()
  const [clientId, setClientId] = useState(view.clientId ?? "")
  const [clientSecret, setClientSecret] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  const { enabled, blocks } = view
  const unsaved = clientId.trim() !== (view.clientId ?? "") || clientSecret !== ""
  const addressBad = blocks.some((b) => ADDRESS_PROBLEMS.includes(b))
  const canTest = blocks.every((b) => b === "not-tested")
  // Being at another address stops a test from here. It says nothing about whether Google works.
  const elsewhere = blocks.includes("opened-elsewhere")
  const switchBlocks = blocks.filter((b) => b !== "opened-elsewhere")
  const working = enabled && switchBlocks.length === 0
  // Testing comes last, so it is only worth mentioning once the rest is right.
  const reasons = switchBlocks.some((b) => b !== "not-tested") ? switchBlocks.filter((b) => b !== "not-tested") : switchBlocks

  function save(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    start(async () => {
      const r = await saveGoogleSettings({ clientId, clientSecret })
      if ("error" in r) return setError(r.error)
      setClientSecret("")
      setClientId(clientId.trim())
      toast.success("Google settings saved.")
      router.refresh()
    })
  }

  function test() {
    setError(null)
    start(async () => {
      const r = await testGoogle()
      if ("error" in r) setError(r.error)
      else window.location.assign(r.url)
    })
  }

  function flip() {
    setError(null)
    start(async () => {
      const r = await switchGoogle(!enabled)
      if ("error" in r) return setError(r.error)
      toast.success(enabled ? "Sign in with Google is off." : "Sign in with Google is on.")
      router.refresh()
    })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          Set up Sign in with Google
          <Badge variant={working ? "secondary" : "outline"} className="ml-2 text-xs">{working ? "On" : enabled ? "On, but not working" : "Off"}</Badge>
        </CardTitle>
        <CardDescription>Optional. Adds a Google button under the password form on the sign-in page. Passwords always keep working.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {reasons.length > 0 && (
          <div className={note}>
            <p className="font-medium">{enabled ? "Google sign-in has stopped working. To fix it:" : "Before you can turn this on:"}</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {reasons.map((b) => (
                <li key={b}>
                  {BLOCK_TEXT[b]}
                  {ADDRESS_PROBLEMS.includes(b) && <> <Link href="/settings?tab=mail" className="underline underline-offset-2">Mail server</Link></>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {elsewhere && view.origin && (
          <p className="text-sm text-muted-foreground">
            {BLOCK_TEXT["opened-elsewhere"]} <a href={`${view.origin}/settings?tab=sign-in`} className="break-all underline underline-offset-2">{view.origin}</a>
          </p>
        )}

        <GoogleGuide redirectUri={addressBad ? null : view.redirectUri} />

        <form onSubmit={save} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="google-client-id" help="signin.google-id">Client ID</Label>
            <Input id="google-client-id" autoComplete="off" spellCheck={false} placeholder="1234567890-abc123.apps.googleusercontent.com" value={clientId} onChange={(e) => setClientId(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="google-client-secret" help="signin.google-secret">Client secret</Label>
            <Input
              id="google-client-secret" type="password" autoComplete="new-password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)}
              placeholder={view.hasSecret ? "Saved. Leave blank to keep it" : "GOCSPX-…"} required={!view.hasSecret}
            />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending || !unsaved}>Save</Button>
            <Button type="button" variant="outline" disabled={pending || unsaved || !canTest} onClick={test}>Test with Google</Button>
          </div>
          {unsaved && <p className="text-xs text-muted-foreground">Save your changes before testing.</p>}
        </form>

        <div className="flex items-center justify-between gap-3 border-t pt-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">Sign in with Google</p>
            <p className="text-xs text-muted-foreground">
              {enabled ? "Turning it off keeps everyone's connections for later." : switchBlocks.length ? "Turns on once everything above is done and the test has passed." : "The test passed. Ready to turn on."}
            </p>
          </div>
          <Button type="button" variant={enabled ? "outline" : "default"} disabled={pending || (!enabled && (switchBlocks.length > 0 || unsaved))} onClick={flip}>{enabled ? "Turn off" : "Turn on"}</Button>
        </div>

        {backupsUnprotected && view.hasSecret && (
          <p className={note}>
            Your backups aren&apos;t protected, so they won&apos;t carry the Google client secret to a server with a different AUTH_SECRET.{" "}
            <Link href="/settings?tab=data" className="underline underline-offset-2">Data &amp; backups</Link>
          </p>
        )}
      </CardContent>
    </Card>
  )
}
