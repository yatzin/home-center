"use client"

import { useMemo, useState, useTransition } from "react"
import { encode } from "uqr"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { confirmAppSetup, confirmEmailSetup, makeRecoveryCodes, startAppSetup, startEmailSetup, turnOffApp, turnOffEmail } from "@/lib/actions/two-factor"

export type TwoFactorTask = "app-on" | "app-off" | "email-on" | "email-off" | "recovery"

const TITLES: Record<TwoFactorTask, string> = {
  "app-on": "Set up an authenticator app",
  "app-off": "Turn off the authenticator app",
  "email-on": "Turn on email codes",
  "email-off": "Turn off email codes",
  recovery: "Make new recovery codes",
}

type Step = { name: "password" } | { name: "app"; secret: string; uri: string } | { name: "email" } | { name: "codes"; codes: string[] }
type Result = { error: string } | { success: true } | { success: true; recoveryCodes: string[] }

/** Password first, then whatever the task needs, then any new recovery codes. */
export function TwoFactorDialog({ task, email, onClose }: { task: TwoFactorTask; email: string; onClose: (changed: boolean) => void }) {
  const [step, setStep] = useState<Step>({ name: "password" })
  const [value, setValue] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [pending, start] = useTransition()

  const go = (next: Step) => { setStep(next); setValue(""); setError(null) }

  function finish(result: Result, message: string) {
    if ("error" in result) return setError(result.error)
    if ("recoveryCodes" in result) return go({ name: "codes", codes: result.recoveryCodes })
    toast.success(message)
    onClose(true)
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    start(async () => {
      if (step.name === "app") return finish(await confirmAppSetup(value), "Authenticator app is on.")
      if (step.name === "email") return finish(await confirmEmailSetup(value), "Email codes are on.")
      if (task === "app-on") {
        const r = await startAppSetup(value)
        return "error" in r ? setError(r.error) : go({ name: "app", ...r })
      }
      if (task === "email-on") {
        const r = await startEmailSetup(value)
        return "error" in r ? setError(r.error) : go({ name: "email" })
      }
      if (task === "app-off") return finish(await turnOffApp(value), "Authenticator app is off.")
      if (task === "email-off") return finish(await turnOffEmail(value), "Email codes are off.")
      finish(await makeRecoveryCodes(value), "New recovery codes made.")
    })
  }

  if (step.name === "codes") {
    const text = step.codes.join("\n")
    return (
      // Closing any other way would lose the codes, which are never shown again.
      <Dialog open onOpenChange={() => undefined}>
        <DialogContent className="max-w-sm" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Save your recovery codes</DialogTitle>
            <DialogDescription>If you lose your phone or can&apos;t get email, one of these signs you in. Each works once. They won&apos;t be shown again.</DialogDescription>
          </DialogHeader>
          <ul className="grid gap-1 rounded-lg border bg-muted/40 p-3 text-center font-mono text-sm">
            {step.codes.map((c) => <li key={c}>{c}</li>)}
          </ul>
          <div className="flex gap-2">
            <Button
              type="button" variant="outline" size="sm"
              onClick={() => (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast.success("Copied."), () => toast.error("Couldn't copy here. Use Download, or select the codes."))}
            >
              Copy
            </Button>
            <a
              className="inline-flex h-8 items-center rounded-lg border px-3 text-sm hover:bg-muted"
              download="homecenter-recovery-codes.txt"
              href={`data:text/plain;charset=utf-8,${encodeURIComponent(`HomeCenter recovery codes for ${email}\nEach works once.\n\n${text}\n`)}`}
            >
              Download
            </a>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-primary" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            I&apos;ve saved these
          </label>
          <DialogFooter>
            <Button type="button" disabled={!saved} onClick={() => onClose(true)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose(false)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{TITLES[task]}</DialogTitle>
          <DialogDescription>
            {step.name === "password" && "Enter your password to continue."}
            {step.name === "app" && "Scan this with an authenticator app, such as Google Authenticator, Microsoft Authenticator or 1Password. Then enter the code it shows."}
            {step.name === "email" && `Enter the 6-digit code sent to ${email}. It can take a minute to arrive.`}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {step.name === "app" && (
            <>
              <QrCode text={step.uri} />
              <p className="text-center text-xs text-muted-foreground">
                Can&apos;t scan it? Type this key into the app:
                <span className="mt-1 block break-all font-mono text-sm text-foreground">{step.secret.match(/.{4}/g)?.join(" ")}</span>
              </p>
            </>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="two-factor-value">{step.name === "password" ? "Current password" : "Code"}</Label>
            <Input
              key={step.name}
              id="two-factor-value"
              type={step.name === "password" ? "password" : "text"}
              autoComplete={step.name === "password" ? "current-password" : "one-time-code"}
              inputMode={step.name === "password" ? undefined : "numeric"}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? "two-factor-error" : undefined}
              autoFocus
              required
            />
            {error && <p id="two-factor-error" role="alert" className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onClose(false)}>Cancel</Button>
            <Button type="submit" disabled={pending}>{pending ? "Checking…" : "Continue"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Drawn here, so the secret never goes to a QR service. Always dark on white, which cameras need. */
function QrCode({ text }: { text: string }) {
  const { data, size } = useMemo(() => encode(text, { border: 2 }), [text])
  const path = data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("")
  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges" className="mx-auto w-48 rounded-lg">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
