import { prisma } from "@/lib/prisma"
import { isRemembered } from "./two-factor/policy"
import { loadSignInSettings } from "./two-factor/state-server"
import { BROWSER_MAX_AGE_DAYS, browserLabel, hashBrowserToken, newBrowserToken } from "./known-browser"

/**
 * An identifier for this browser when this person has signed in on it before, else null.
 * The row's id, not the token: it survives the token changing, and so do failure counts.
 */
export async function knownBrowser(userId: string, token: string | null): Promise<string | null> {
  if (!token) return null
  const tokenHash = hashBrowserToken(token)
  const row = await prisma.userBrowser.findUnique({ where: { tokenHash_userId: { tokenHash, userId } }, select: { id: true } })
  return row?.id ?? null
}

const DAY = 86_400_000

/**
 * Drops "remember this computer" from anything past the household's limit. Runs before
 * lastUsedAt is ever moved forward, or using an expired computer would bring it back.
 */
async function expireRemembered(userId: string): Promise<void> {
  const { rememberDays } = await loadSignInSettings()
  if (rememberDays === 0) return
  const cutoff = new Date(Date.now() - rememberDays * DAY)
  await prisma.userBrowser.updateMany({ where: { userId, rememberedAt: { not: null }, lastUsedAt: { lt: cutoff } }, data: { rememberedAt: null } })
}

/** Whether this person ticked "Remember this computer" here, within the household's limit. */
export async function isRememberedHere(userId: string, token: string | null): Promise<boolean> {
  if (!token) return false
  const [row, { rememberDays }] = await Promise.all([
    prisma.userBrowser.findUnique({ where: { tokenHash_userId: { tokenHash: hashBrowserToken(token), userId } }, select: { rememberedAt: true, lastUsedAt: true } }),
    loadSignInSettings(),
  ])
  return !!row && isRemembered(row, rememberDays, new Date())
}

/** Stops every remembered computer, or one of them, from skipping the code. They stay known. */
export const forgetComputers = (userId: string, id?: string) =>
  prisma.userBrowser.updateMany({ where: { userId, ...(id ? { id } : {}) }, data: { rememberedAt: null } })

export type RememberedComputer = { id: string; label: string | null; lastUsedAt: Date; current: boolean }

export async function listRemembered(userId: string, currentToken: string | null): Promise<RememberedComputer[]> {
  await expireRemembered(userId)
  const current = currentToken ? hashBrowserToken(currentToken) : null
  const rows = await prisma.userBrowser.findMany({ where: { userId, rememberedAt: { not: null } }, orderBy: { lastUsedAt: "desc" } })
  return rows.map((r) => ({ id: r.id, label: r.label, lastUsedAt: r.lastUsedAt, current: r.tokenHash === current }))
}

/**
 * Counts a visit as use, so someone who never signs out keeps their computer remembered.
 * Writes at most once an hour per browser: often enough for a one-day limit to count from last use.
 */
export async function touchBrowser(userId: string, token: string | null): Promise<void> {
  if (!token) return
  const where = { tokenHash: hashBrowserToken(token), userId, lastUsedAt: { lt: new Date(Date.now() - DAY / 24) } }
  if (!(await prisma.userBrowser.findFirst({ where, select: { id: true } }))) return
  await expireRemembered(userId)
  await prisma.userBrowser.updateMany({ where, data: { lastUsedAt: new Date() } })
}

/**
 * Called after a successful sign-in; returns the token for the cookie. The token
 * changes every time, for everyone known on this browser, so a copied or planted
 * cookie stops working at the next sign-in. `remember` is the answer given with a code;
 * leave it out when no code was asked for, and an earlier answer stands.
 */
export async function markBrowserKnown(userId: string, oldToken: string | null, userAgent: string | null, remember?: boolean): Promise<string> {
  await expireRemembered(userId)
  const token = newBrowserToken()
  const tokenHash = hashBrowserToken(token)
  const now = new Date()
  const label = browserLabel(userAgent)
  const rememberedAt = remember === undefined ? undefined : remember ? now : null
  await prisma.$transaction([
    ...(oldToken ? [prisma.userBrowser.updateMany({ where: { tokenHash: hashBrowserToken(oldToken) }, data: { tokenHash } })] : []),
    prisma.userBrowser.upsert({
      where: { tokenHash_userId: { tokenHash, userId } },
      create: { userId, tokenHash, label, lastUsedAt: now, rememberedAt },
      update: { label, lastUsedAt: now, rememberedAt },
    }),
    prisma.userBrowser.deleteMany({ where: { lastUsedAt: { lt: new Date(now.getTime() - BROWSER_MAX_AGE_DAYS * DAY) } } }),
  ])
  return token
}
