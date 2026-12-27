"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { updateSignInPolicy } from "@/lib/actions/two-factor"
import { MAX_REMEMBER_DAYS, type TwoFactorRule } from "@/lib/two-factor/policy"

const RULES: Record<TwoFactorRule, string> = { NOBODY: "Nobody (each person chooses)", ADMINS: "Admins", EVERYONE: "Everyone" }
const PERIODS: Record<string, string> = { "30": "30 days", "90": "90 days", "0": "Forever", custom: "My own number of days" }

/** Admin only: the household's sign-in rules. */
export function SignInPolicy({ initial }: { initial: { requireTwoFactor: TwoFactorRule; rememberDays: number } }) {
  const preset = String(initial.rememberDays) in PERIODS
  const [rule, setRule] = useState<TwoFactorRule>(initial.requireTwoFactor)
  const [period, setPeriod] = useState(preset ? String(initial.rememberDays) : "custom")
  const [days, setDays] = useState(preset ? "" : String(initial.rememberDays))
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()

  function save(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    // 0 means forever, which has its own choice, so it isn't accepted as a typed number.
    if (period === "custom" && Number(days) === 0) return setError(`Enter a whole number of days from 1 to ${MAX_REMEMBER_DAYS}.`)
    start(async () => {
      const r = await updateSignInPolicy({ requireTwoFactor: rule, rememberDays: period === "custom" ? days : Number(period) })
      if ("error" in r) setError(r.error)
      else toast.success("Sign-in rules saved.")
    })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Household rules</CardTitle>
        <CardDescription>These apply to everyone who signs in here.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="require-two-factor" help="signin.require">Require two-factor for</Label>
            <Select value={rule} onValueChange={(v) => v && setRule(v as TwoFactorRule)}>
              <SelectTrigger id="require-two-factor" className="w-full sm:w-72"><SelectValue>{(v: TwoFactorRule) => RULES[v]}</SelectValue></SelectTrigger>
              <SelectContent>{Object.entries(RULES).map(([v, label]) => <SelectItem key={v} value={v}>{label}</SelectItem>)}</SelectContent>
            </Select>
            {rule !== "NOBODY" && <p className="text-xs text-muted-foreground">Applies to people already signed in as soon as they open another page.</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="remember-period" help="signin.remember">Remember a computer for</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={period} onValueChange={(v) => v && setPeriod(v)}>
                <SelectTrigger id="remember-period" className="w-full sm:w-72"><SelectValue>{(v: string) => PERIODS[v]}</SelectValue></SelectTrigger>
                <SelectContent>{["30", "90", "0", "custom"].map((v) => <SelectItem key={v} value={v}>{PERIODS[v]}</SelectItem>)}</SelectContent>
              </Select>
              {period === "custom" && (
                <Input type="number" min={1} max={MAX_REMEMBER_DAYS} required aria-label="Days" value={days} onChange={(e) => setDays(e.target.value)} className="w-28" />
              )}
            </div>
            <p className="text-xs text-muted-foreground">Counted from the last time it was used. Browsers forget after 400 days without signing in, even with Forever.</p>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        </form>
      </CardContent>
    </Card>
  )
}
