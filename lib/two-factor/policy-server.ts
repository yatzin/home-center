import { prisma } from "@/lib/prisma"
import { mailReady } from "./challenge-server"
import { MAX_REMEMBER_DAYS, parseRememberDays, TWO_FACTOR_RULES, type TwoFactorRule } from "./policy"
import { loadSignInSettings, loadTwoFactorState } from "./state-server"

/** Saves the household's sign-in rules. The caller has checked this is an admin. */
export async function saveSignInPolicy(adminId: string, input: { requireTwoFactor: unknown; rememberDays: unknown }): Promise<{ success: true } | { error: string }> {
  const rememberDays = parseRememberDays(input.rememberDays)
  if (rememberDays === null) return { error: `Enter a whole number of days from 1 to ${MAX_REMEMBER_DAYS}.` }
  if (!TWO_FACTOR_RULES.includes(input.requireTwoFactor as TwoFactorRule)) return { error: "Choose who has to use two-factor." }
  const requireTwoFactor = input.requireTwoFactor as TwoFactorRule

  // Proven on the admin's own account first, so a rule can't lock out the person who made it.
  if (requireTwoFactor !== "NOBODY" && requireTwoFactor !== (await loadSignInSettings()).requireTwoFactor) {
    const own = await loadTwoFactorState(adminId)
    if (own.app !== "on" && !(own.email && (await mailReady()))) return { error: "Turn on two-factor for your own account first, then require it." }
  }
  const data = { requireTwoFactor, rememberDays }
  await prisma.signInSettings.upsert({ where: { id: "singleton" }, create: data, update: data })
  return { success: true }
}
