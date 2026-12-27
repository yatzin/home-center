import { createHmac, timingSafeEqual } from "node:crypto"

// Google only tells us who someone is. The intent, a signed cookie set on the way
// out, says what they were doing: signing in, testing the setup, or connecting
// their account. Its signature covers the trip's state value, so it fits that trip only.
// The state itself is long and stays out: a reverse proxy may refuse a reply whose
// cookies add up to more than about 3 KB.

export const INTENT_COOKIE = "hc_google"
export const INTENT_MINUTES = 10

export type GoogleIntent = { purpose: "sign-in" } | { purpose: "test" | "connect"; userId: string; sessionVersion: number; fingerprint: string }

function sign(body: string, state: string): string {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw new Error("AUTH_SECRET is not set")
  return createHmac("sha256", secret).update(`homecenter.google-intent:${state}:${body}`).digest("base64url")
}

export function sealIntent(intent: GoogleIntent, state: string, now: Date): string {
  const body = Buffer.from(JSON.stringify({ intent, until: now.getTime() + INTENT_MINUTES * 60_000 })).toString("base64url")
  return `${body}.${sign(body, state)}`
}

/** Null unless it is ours, still valid, and from the trip that is coming back. */
export function openIntent(value: string | null, state: string | null, now: Date): GoogleIntent | null {
  const [body, signature] = value?.split(".") ?? []
  if (!body || !signature || !state) return null
  const [given, expected] = [Buffer.from(signature), Buffer.from(sign(body, state))]
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const sealed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { intent: GoogleIntent; until: number }
  return sealed.until > now.getTime() ? sealed.intent : null
}
