"use client"

import { useState, useTransition } from "react"
import { signOut } from "next-auth/react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { connectMyGoogle, disconnectMyGoogle } from "@/lib/actions/google"

/** The signed-in person's own Google account. */
export function GoogleConnection({ email, available }: { email: string | null; available: boolean }) {
  const [asking, setAsking] = useState(false)
  const connected = email !== null
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Your Google account</CardTitle>
        <CardDescription>
          {connected
            ? "You can use it to sign in instead of your password and code. Changing your password doesn't disconnect it."
            : "Connect one to sign in with it instead of your password. It can have a different email address from the one you use here."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{connected ? "Connected" : "Not connected"}</p>
            {connected && <p className="break-words text-xs text-muted-foreground">{email || "A Google account"}</p>}
          </div>
          <Button size="sm" variant={connected ? "ghost" : "default"} onClick={() => setAsking(true)}>{connected ? "Disconnect" : "Connect"}</Button>
        </div>
        {connected && !available && <p className="text-sm text-muted-foreground">Google sign-in isn&apos;t available right now, or not at the address you&apos;re using. Your password works everywhere.</p>}
        <p className="text-xs text-muted-foreground">Google sign-in skips HomeCenter&apos;s two-factor code. Turn on 2-Step Verification in your Google account.</p>
      </CardContent>
      {asking && <PasswordDialog connected={connected} onClose={() => setAsking(false)} />}
    </Card>
  )
}

function PasswordDialog({ connected, onClose }: { connected: boolean; onClose: () => void }) {
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    start(async () => {
      if (connected) {
        const r = await disconnectMyGoogle(password)
        if ("error" in r) return setError(r.error)
        return void (await signOut({ callbackUrl: "/login" }))
      }
      const r = await connectMyGoogle(password)
      if ("error" in r) setError(r.error)
      else window.location.assign(r.url)
    })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{connected ? "Disconnect your Google account" : "Connect your Google account"}</DialogTitle>
          <DialogDescription>{connected ? "This signs you out everywhere. You'll sign in with your password from then on." : "Enter your HomeCenter password, then choose the account at Google."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="google-password">Current password</Label>
            <Input
              id="google-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
              aria-invalid={!!error} aria-describedby={error ? "google-password-error" : undefined} autoFocus required
            />
            {error && <p id="google-password-error" role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending ? "Checking…" : connected ? "Disconnect" : "Continue to Google"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
