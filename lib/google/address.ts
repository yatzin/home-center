// Google only sends people back to an address on the public internet's naming
// system, over HTTPS. Checked here so the reason shows up in Settings instead of
// on one of Google's error pages.

export type AddressProblem = "missing" | "http" | "ip" | "single-word" | "local-name"

const LOCAL_ENDINGS = /\.(local|localdomain|lan|home|internal|intranet|private|corp|home\.arpa)$/

export function originOf(address: string | null | undefined): string | null {
  try {
    const url = new URL(address ?? "")
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null
  } catch {
    return null
  }
}

export function addressProblem(publicUrl: string | null): AddressProblem | null {
  const origin = originOf(publicUrl)
  if (!origin) return "missing"
  const { hostname, protocol } = new URL(origin)
  // Google makes an exception for the computer itself, which is how this is tried out.
  if (hostname === "localhost" || hostname === "127.0.0.1") return null
  if (hostname.startsWith("[") || /^\d+(\.\d+){3}$/.test(hostname)) return "ip"
  if (!hostname.includes(".")) return "single-word"
  if (LOCAL_ENDINGS.test(hostname)) return "local-name"
  return protocol === "https:" ? null : "http"
}

/** What has to be entered at Google, character for character. */
export const redirectUri = (publicUrl: string) => `${originOf(publicUrl)}/api/auth/callback/google`
