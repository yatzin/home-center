import { createHash, createHmac, randomBytes, randomInt } from "node:crypto"

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

/** What someone typed, without spaces. Anything that isn't text counts as nothing. */
export const cleanCode = (input: unknown) => (typeof input === "string" ? input.replace(/\s/g, "") : "")

// No 0, O, 1, I or L, which are easy to mix up on paper.
const READABLE = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

/** Ten one-time codes for when the phone or the inbox is gone. About 79 random bits each. */
export function newRecoveryCodes(): string[] {
  const codes = new Set<string>()
  while (codes.size < 10) {
    const chars = Array.from({ length: 16 }, () => READABLE[randomInt(READABLE.length)]).join("")
    codes.add(chars.match(/.{4}/g)!.join("-"))
  }
  return [...codes]
}

/** Not keyed by AUTH_SECRET on purpose: these must still work after it changes. They are too random to guess from the hash. */
export const hashRecoveryCode = (input: string) => sha256(cleanCode(input).replace(/-/g, "").toUpperCase())

export const newEmailCode = () => String(randomInt(1_000_000)).padStart(6, "0")

/** Keyed, because six digits could be guessed from a plain hash. `context` ties a code to the one thing it was sent for. */
export function hashEmailCode(code: string, context: string): string {
  const secret = process.env.AUTH_SECRET
  if (!secret) throw new Error("AUTH_SECRET is not set")
  return createHmac("sha256", secret).update(`homecenter.email-code:${context}:${code}`).digest("hex")
}

export const newTicketToken = () => randomBytes(32).toString("base64url")
export const hashTicketToken = sha256
