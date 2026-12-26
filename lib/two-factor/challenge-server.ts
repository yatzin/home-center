import { prisma } from "@/lib/prisma"
import { createLoginThrottle } from "@/lib/login-throttle"
import { passwordResetAvailable } from "@/lib/password-reset-server"
import { sendMail } from "@/lib/notifications/mailer"
import { decrypt } from "@/lib/secret-box"
import { CODE_EMAIL_LIMITS, CODE_LIMITS, TICKET_TRIES, liveTicket, type ChallengeDeps, type Methods } from "./challenge"

type Throttles = Pick<ChallengeDeps, "codeThrottle" | "emailThrottle">

export const newChallengeThrottles = (now?: () => number): Throttles => ({
  codeThrottle: createLoginThrottle({ ...CODE_LIMITS, now }),
  emailThrottle: createLoginThrottle({ ...CODE_EMAIL_LIMITS, now }),
})

// On globalThis like the sign-in throttle, so every bundle shares one count.
const g = globalThis as unknown as { __hcCodeThrottles?: Throttles }
export const sharedThrottles = (g.__hcCodeThrottles ??= newChallengeThrottles())

/** Email codes need the same thing password reset does: a mail server that works. */
export const mailReady = passwordResetAvailable

export async function loadMethods(userId: string): Promise<Methods> {
  const row = await prisma.twoFactor.findUnique({ where: { userId }, select: { totpSecretEnc: true, totpLastStep: true, emailEnabled: true } })
  if (!row) return { app: null, email: false }
  const secret = row.totpSecretEnc ? decrypt(row.totpSecretEnc) : null
  return { app: !row.totpSecretEnc ? null : secret === null ? "unreadable" : { secret, lastStep: row.totpLastStep }, email: row.emailEnabled }
}

class NotClaimed extends Error {}

export function challengeDeps(over: Partial<ChallengeDeps> = {}): ChallengeDeps {
  return {
    methods: loadMethods,
    createTicket: async (data, now) => {
      await prisma.$transaction([
        prisma.signInTicket.deleteMany({ where: { expiresAt: { lte: now } } }),
        prisma.emailCode.deleteMany({ where: { expiresAt: { lte: now } } }),
        prisma.signInTicket.create({ data }),
      ])
    },
    findTicket: (tokenHash) =>
      prisma.signInTicket.findUnique({
        where: { tokenHash },
        select: {
          id: true, sessionVersion: true, expiresAt: true, emailCodeHash: true, emailCodeExpiresAt: true,
          user: { select: { id: true, name: true, email: true, role: true, mustResetPassword: true, sessionVersion: true } },
        },
      }),
    reserveTry: async (id) => {
      const rows = await prisma.$queryRaw<{ failures: number | bigint }[]>`UPDATE "SignInTicket" SET "failures" = "failures" + 1 WHERE "id" = ${id} AND "failures" < ${TICKET_TRIES} RETURNING "failures"`
      return rows.length ? Number(rows[0].failures) : null
    },
    deleteTicket: async (id) => void (await prisma.signInTicket.deleteMany({ where: { id } })),
    complete: async (ticketId, userId, claim) => {
      try {
        await prisma.$transaction(async (tx) => {
          const one = (r: { count: number }) => {
            if (r.count !== 1) throw new NotClaimed()
          }
          one(await tx.signInTicket.deleteMany({ where: { id: ticketId, ...(claim.kind === "email" ? { emailCodeHash: claim.codeHash } : {}) } }))
          if (claim.kind === "app") {
            one(await tx.twoFactor.updateMany({
              where: { userId, totpSecretEnc: { not: null }, OR: [{ totpLastStep: null }, { totpLastStep: { lt: claim.step } }] },
              data: { totpLastStep: claim.step },
            }))
          }
          if (claim.kind === "recovery") one(await tx.recoveryCode.updateMany({ where: { userId, codeHash: claim.codeHash, usedAt: null }, data: { usedAt: new Date() } }))
        })
        return true
      } catch (error) {
        if (error instanceof NotClaimed) return false
        throw error
      }
    },
    storeEmailCode: async (id, emailCodeHash, emailCodeExpiresAt) => void (await prisma.signInTicket.updateMany({ where: { id }, data: { emailCodeHash, emailCodeExpiresAt } })),
    mailReady,
    send: async (message) => void (await sendMail(message)),
    now: () => new Date(),
    ...sharedThrottles,
    ...over,
  }
}

/** What the code page needs to show, or null when there is nothing to complete. */
export async function loadTicketView(token: string | null) {
  const deps = challengeDeps()
  const ticket = await liveTicket(token, deps)
  if (!ticket) return null
  const methods = await loadMethods(ticket.user.id)
  const [name, domain] = ticket.user.email.split("@")
  return { app: methods.app !== null, email: methods.email, maskedEmail: `${name.slice(0, 1)}•••@${domain ?? ""}`, emailSent: ticket.emailCodeHash !== null }
}
