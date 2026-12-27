import { createHmac } from "node:crypto"
import { addressProblem, originOf, type AddressProblem } from "./address"
import type { GoogleBlock } from "./blocks"

export { BLOCK_TEXT, type GoogleBlock } from "./blocks"

type Setup = { publicUrl: string; clientId: string; clientSecret: string }

/** Stands for one exact setup. Stored when a test passes, so any later change needs a new test. */
export function googleFingerprint({ publicUrl, clientId, clientSecret }: Setup): string {
  return createHmac("sha256", clientSecret).update(`${originOf(publicUrl)}\n${clientId}`).digest("hex")
}

export type GoogleCheck = {
  publicUrl: string | null
  /** AUTH_URL, when set. Auth.js builds the return address from it. */
  authUrl: string | null
  /** The address this page was opened at; null where that doesn't matter. */
  openedAt: string | null
  clientId: string | null
  clientSecret: string | null
  secretUnreadable: boolean
  testedFingerprint: string | null
}

/** Everything in the way of Google sign-in, in the order it gets set up. */
export function googleBlocks(c: GoogleCheck): GoogleBlock[] {
  const blocks: GoogleBlock[] = []
  const problem: AddressProblem | null = addressProblem(c.publicUrl)
  const origin = originOf(c.publicUrl)
  const authOrigin = originOf(c.authUrl)
  if (problem) blocks.push(problem)
  else if (authOrigin && authOrigin !== origin) blocks.push("auth-url-differs")
  else if (c.openedAt && originOf(c.openedAt) !== origin) {
    const sameHost = originOf(c.openedAt) !== null && new URL(c.openedAt).host === new URL(origin!).host
    // A proxy may not say that it added HTTPS. That's fine when AUTH_URL already gives the full address.
    if (!sameHost) blocks.push("opened-elsewhere")
    else if (!authOrigin) blocks.push("https-hidden")
  }
  if (!c.clientId) blocks.push("no-client-id")
  if (c.secretUnreadable) blocks.push("secret-unreadable")
  else if (!c.clientSecret) blocks.push("no-secret")
  const current = c.publicUrl && c.clientId && c.clientSecret ? googleFingerprint({ publicUrl: c.publicUrl, clientId: c.clientId, clientSecret: c.clientSecret }) : null
  if (!current || current !== c.testedFingerprint) blocks.push("not-tested")
  return blocks
}
