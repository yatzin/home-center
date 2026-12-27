import { isDefaultPassword } from "./install/default-password"

export const MIN_PASSWORD_LENGTH = 6

export type PasswordChangeError = "wrong-current" | "paused" | "short" | "default" | "mismatch"

export const PASSWORD_ERROR_TEXT: Record<PasswordChangeError, string> = {
  "wrong-current": "Your current password is not correct.",
  paused: "Too many wrong tries. Wait 15 minutes, then try again.",
  short: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
  default: "Choose a password other than the default one.",
  mismatch: "Passwords do not match.",
}

/** Which field of the change-password form an error belongs to. */
export const PASSWORD_ERROR_FIELD: Record<PasswordChangeError, "current" | "next" | "confirm"> = {
  "wrong-current": "current",
  paused: "current",
  short: "next",
  default: "next",
  mismatch: "confirm",
}

/**
 * Someone holding only a signed-in browser must not be able to set a new
 * password, so the current one is required — except on a forced reset, where
 * the temporary password was used to sign in moments ago.
 */
export async function checkPasswordChange(
  input: { current: string; next: string; confirm: string },
  account: { mustResetPassword: boolean },
  confirmCurrent: (password: string) => Promise<"ok" | "wrong" | "paused">
): Promise<PasswordChangeError | null> {
  if (!account.mustResetPassword) {
    const result = input.current ? await confirmCurrent(input.current) : "wrong"
    if (result !== "ok") return result === "paused" ? "paused" : "wrong-current"
  }
  if (input.next.length < MIN_PASSWORD_LENGTH) return "short"
  if (isDefaultPassword(input.next)) return "default"
  if (input.next !== input.confirm) return "mismatch"
  return null
}
