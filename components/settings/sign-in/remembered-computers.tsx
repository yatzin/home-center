"use client"

import { useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useFormat } from "@/components/regional-provider"
import { forgetRememberedComputer } from "@/lib/actions/two-factor"
import type { RememberedComputer } from "@/lib/known-browser-server"

/** The computers that skip the code for the signed-in person. */
export function RememberedComputers({ computers }: { computers: RememberedComputer[] }) {
  const fmt = useFormat()
  const router = useRouter()
  const [pending, start] = useTransition()

  function forget(id?: string) {
    start(async () => {
      await forgetRememberedComputer(id)
      toast.success(id ? "Computer removed." : "All computers removed.")
      router.refresh()
    })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Remembered computers</CardTitle>
        <CardDescription>These ask for your password but not a code. Changing your password removes them all.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {computers.length === 0 ? (
          <p className="text-sm text-muted-foreground">None. Tick “Remember this computer” when you enter a code to add one.</p>
        ) : (
          <>
            <ul className="divide-y rounded-lg border">
              {computers.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{c.label ?? "Unknown browser"}</span>
                    {c.current && <Badge variant="outline" className="ml-2 text-xs">This computer</Badge>}
                    <span className="block text-xs text-muted-foreground">Last used {fmt.date(c.lastUsedAt)}</span>
                  </span>
                  <Button variant="ghost" size="sm" disabled={pending} onClick={() => forget(c.id)}>Remove</Button>
                </li>
              ))}
            </ul>
            {computers.length > 1 && <Button variant="outline" size="sm" disabled={pending} onClick={() => forget()}>Remove all</Button>}
          </>
        )}
      </CardContent>
    </Card>
  )
}
