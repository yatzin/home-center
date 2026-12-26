// The password a new install's admin account starts with. It is published in the
// README, so it only ever gets someone as far as choosing a new one.

export const DEFAULT_PASSWORD = "changeme"

export function isDefaultPassword(password: string): boolean {
  return password === DEFAULT_PASSWORD
}
