export type StoredSecrets = Record<"mail" | "llm" | "pushUrl" | "pushToken" | "paperless" | "backup", string | null>

const LABELS: [keyof StoredSecrets, string][] = [
  ["mail", "Mail password"],
  ["llm", "AI key"],
  ["pushUrl", "Push address"],
  ["pushToken", "Push token"],
  ["paperless", "Paperless token"],
  ["backup", "Backup password"],
]

/** Names the stored secrets that no longer decrypt, which almost always means AUTH_SECRET changed. */
export function unreadableSecrets(stored: StoredSecrets, decrypt: (value: string) => string | null): string[] {
  return LABELS.filter(([key]) => stored[key] && decrypt(stored[key]) === null).map(([, label]) => label)
}
