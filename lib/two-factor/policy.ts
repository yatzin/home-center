// Household rules for two-factor. The defaults change nothing for anyone.

export const DEFAULT_REMEMBER_DAYS = 90
/** Browsers drop a cookie after 400 days at most. */
export const MAX_REMEMBER_DAYS = 400

export const TWO_FACTOR_RULES = ["NOBODY", "ADMINS", "EVERYONE"] as const
export type TwoFactorRule = (typeof TWO_FACTOR_RULES)[number]

/** Whole days, where 0 means forever; null when it isn't a valid choice. */
export function parseRememberDays(input: unknown): number | null {
  const n = typeof input === "string" && input.trim() ? Number(input) : input
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_REMEMBER_DAYS ? n : null
}

/** Whether a computer still skips the code. Checked against today's setting, so shortening it applies at once. */
export function isRemembered(browser: { rememberedAt: Date | null; lastUsedAt: Date }, days: number, now: Date): boolean {
  if (!browser.rememberedAt) return false
  return days === 0 || now.getTime() - browser.lastUsedAt.getTime() <= days * 86_400_000
}

export function ruleCovers(rule: TwoFactorRule, role: string): boolean {
  return rule === "EVERYONE" || (rule === "ADMINS" && role === "ADMIN")
}

export const mustSetUp = (rule: TwoFactorRule, role: string, hasMethod: boolean) => !hasMethod && ruleCovers(rule, role)
