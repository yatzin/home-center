import { prisma } from "@/lib/prisma"
import { decrypt } from "@/lib/secret-box"
import { DEFAULT_REMEMBER_DAYS, type TwoFactorRule } from "./policy"

export async function loadSignInSettings(): Promise<{ requireTwoFactor: TwoFactorRule; rememberDays: number }> {
  const row = await prisma.signInSettings.findUnique({ where: { id: "singleton" } })
  return { requireTwoFactor: row?.requireTwoFactor ?? "NOBODY", rememberDays: row?.rememberDays ?? DEFAULT_REMEMBER_DAYS }
}

export type TwoFactorState = { app: "on" | "off" | "unreadable"; email: boolean; recoveryLeft: number }

export async function loadTwoFactorState(userId: string): Promise<TwoFactorState> {
  const [row, recoveryLeft] = await Promise.all([
    prisma.twoFactor.findUnique({ where: { userId }, select: { totpSecretEnc: true, emailEnabled: true } }),
    prisma.recoveryCode.count({ where: { userId, usedAt: null } }),
  ])
  const app = !row?.totpSecretEnc ? "off" : decrypt(row.totpSecretEnc) === null ? "unreadable" : "on"
  return { app, email: row?.emailEnabled ?? false, recoveryLeft }
}
