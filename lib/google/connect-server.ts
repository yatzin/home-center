import { prisma } from "@/lib/prisma"

export type ConnectResult = "connected" | "taken" | "has-other" | "expired"

/**
 * Ties a Google account to a person. The caller has checked who they are; `sessionVersion`
 * is the one it saw, so a password reset in between wins.
 */
export async function connectGoogle(userId: string, google: { id: string; email: string }, sessionVersion: number): Promise<ConnectResult> {
  const existing = await settled(userId, google.id)
  if (existing) return existing
  try {
    return await prisma.$transaction(async (tx) => {
      // Changes nothing, but as a write it holds off a reset until the connection is in.
      const { count } = await tx.user.updateMany({ where: { id: userId, sessionVersion }, data: { sessionVersion } })
      if (count !== 1) return "expired"
      await tx.googleConnection.create({ data: { userId, googleId: google.id, email: google.email } })
      return "connected"
    })
  } catch (error) {
    // Two people, or two tabs, at the same moment: the database let one through.
    const now = await settled(userId, google.id)
    if (now) return now
    throw error
  }
}

async function settled(userId: string, googleId: string): Promise<ConnectResult | null> {
  const rows = await prisma.googleConnection.findMany({ where: { OR: [{ userId }, { googleId }] } })
  const own = rows.find((r) => r.userId === userId)
  if (own) return own.googleId === googleId ? "connected" : "has-other"
  return rows.length ? "taken" : null
}

/** By Google's own ID, never by email. */
export async function userForGoogle(googleId: string): Promise<{ id: string; name: string; email: string; sessionVersion: number } | null> {
  const row = await prisma.googleConnection.findUnique({ where: { googleId }, select: { user: { select: { id: true, name: true, email: true, sessionVersion: true } } } })
  return row?.user ?? null
}

/** Also ends their sessions, since one may have been started with that Google account. */
export async function disconnectGoogle(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.googleConnection.deleteMany({ where: { userId } })
    if (count) await tx.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } })
  })
}
