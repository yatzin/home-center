// How a trip to Google can end. Only these names travel in the address bar.

export const GOOGLE_RESULTS = ["tested", "connected", "cancelled", "not-connected", "taken", "has-other", "unavailable", "expired", "bad-client", "unreachable", "failed"] as const
export type GoogleResult = (typeof GOOGLE_RESULTS)[number]

const PASSWORD = "You can still sign in with your password."

const LOGIN: Partial<Record<GoogleResult, string>> = {
  cancelled: "Google sign-in was cancelled.",
  "not-connected": "This Google account isn't connected. Sign in with your password, then connect it in Settings → Sign-in.",
  unavailable: `Google sign-in isn't available right now. ${PASSWORD}`,
  expired: "That took too long or was started somewhere else. Try again.",
  "bad-client": `Google didn't accept this HomeCenter's setup, so an admin needs to check it. ${PASSWORD}`,
  unreachable: `HomeCenter couldn't reach Google. ${PASSWORD}`,
}

const SETTINGS: Record<GoogleResult, string> = {
  tested: "The test passed. You can turn on Sign in with Google now.",
  connected: "Your Google account is connected. You can use it the next time you sign in.",
  cancelled: "Cancelled at Google. Nothing was changed.",
  "not-connected": "That Google account isn't connected.",
  taken: "That Google account is already connected to someone else here. Nothing was changed.",
  "has-other": "You already have a different Google account connected. Disconnect it first.",
  unavailable: "Google sign-in isn't ready, or its settings changed since you started. Nothing was changed.",
  expired: "That took too long, or you signed in again since you started. Nothing was changed. Try again.",
  "bad-client": "Google didn't accept the client secret. Copy it again, or add a new one at Google, then save and test.",
  unreachable: "HomeCenter couldn't reach Google. Check that this server can get to the internet, then try again.",
  failed: "Google sign-in didn't work. Nothing was changed. The server log says why.",
}

const isResult = (v: unknown): v is GoogleResult => GOOGLE_RESULTS.includes(v as GoogleResult)

export const loginMessage = (v: unknown): string | null => (isResult(v) ? (LOGIN[v] ?? `Google sign-in didn't work. ${PASSWORD}`) : null)

export const settingsMessage = (v: unknown): { text: string; good: boolean } | null => (isResult(v) ? { text: SETTINGS[v], good: v === "tested" || v === "connected" } : null)

export const loginPath = (r: GoogleResult) => `/login?google=${r}`
export const settingsPath = (r: GoogleResult) => `/settings?tab=sign-in&google=${r}`
