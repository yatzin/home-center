import { prisma } from "@/lib/prisma"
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

/**
 * Called after a successful sign-in; returns the token for the cookie. The token
 * changes every time, for everyone known on this browser, so a copied or planted
 * cookie stops working at the next sign-in.
 */
export async function markBrowserKnown(userId: string, oldToken: string | null, userAgent: string | null): Promise<string> {
  const token = newBrowserToken()
  const tokenHash = hashBrowserToken(token)
  const now = new Date()
  const label = browserLabel(userAgent)
  await prisma.$transaction([
    ...(oldToken ? [prisma.userBrowser.updateMany({ where: { tokenHash: hashBrowserToken(oldToken) }, data: { tokenHash } })] : []),
    prisma.userBrowser.upsert({
      where: { tokenHash_userId: { tokenHash, userId } },
      create: { userId, tokenHash, label, lastUsedAt: now },
      update: { label, lastUsedAt: now },
    }),
    prisma.userBrowser.deleteMany({ where: { lastUsedAt: { lt: new Date(now.getTime() - BROWSER_MAX_AGE_DAYS * 86_400_000) } } }),
  ])
  return token
}
