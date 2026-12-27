export type StoredSecrets = Record<"mail" | "llm" | "pushUrl" | "pushToken" | "paperless" | "google" | "backup", string | null> & { apps: string[] }

export const AUTHENTICATOR_APPS = "Authenticator apps"

const LABELS: [Exclude<keyof StoredSecrets, "apps">, string][] = [
  ["mail", "Mail password"],
  ["llm", "AI key"],
  ["pushUrl", "Push address"],
  ["pushToken", "Push token"],
  ["paperless", "Paperless token"],
  ["google", "Google sign-in secret"],
  ["backup", "Backup password"],
]

/** Names the stored secrets that no longer decrypt, which almost always means AUTH_SECRET changed. */
export function unreadableSecrets(stored: StoredSecrets, decrypt: (value: string) => string | null): string[] {
  const names = LABELS.filter(([key]) => stored[key] && decrypt(stored[key]) === null).map(([, label]) => label)
  return stored.apps.some((v) => decrypt(v) === null) ? [...names, AUTHENTICATOR_APPS] : names
}
