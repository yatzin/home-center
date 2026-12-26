import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { cleanCode } from "./codes"

// Codes from an authenticator app (RFC 6238), with the settings every app supports:
// SHA-1, six digits, a new code every 30 seconds.

const PERIOD_SECONDS = 30
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

export function base32(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ""
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out
}

function fromBase32(text: string): Buffer {
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const char of text) {
    const n = ALPHABET.indexOf(char)
    if (n < 0) throw new Error("Not a base32 secret")
    value = (value << 5) | n
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
    value &= (1 << bits) - 1
  }
  return Buffer.from(out)
}

export const newTotpSecret = () => base32(randomBytes(20))

export const totpStep = (now: Date) => Math.floor(now.getTime() / 1000 / PERIOD_SECONDS)

export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac("sha1", fromBase32(secret)).update(counter).digest()
  const offset = mac[mac.length - 1] & 15
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0")
}

/**
 * The step a typed code belongs to, or null. One step either way allows for a clock
 * that is slightly off; a step already used is refused, so a code works only once.
 */
export function matchTotp(secret: string, input: string, now: Date, lastStep: number | null): number | null {
  const code = cleanCode(input)
  if (!/^\d{6}$/.test(code)) return null
  const current = totpStep(now)
  for (const step of [current, current - 1, current + 1]) {
    if (lastStep !== null && step <= lastStep) continue
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code))) return step
  }
  return null
}

/** What the QR code holds. */
export function totpUri(secret: string, email: string): string {
  return `otpauth://totp/HomeCenter:${encodeURIComponent(email)}?secret=${secret}&issuer=HomeCenter&algorithm=SHA1&digits=6&period=${PERIOD_SECONDS}`
}
