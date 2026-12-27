import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { forgetComputers } from "@/lib/known-browser-server"
import { createLoginThrottle } from "@/lib/login-throttle"
import { sendMail } from "@/lib/notifications/mailer"
import { decrypt, encrypt } from "@/lib/secret-box"
import { emailTaken } from "@/lib/user-email-server"
import { codeEmail, EMAIL_CODE_MINUTES, TICKET_TRIES } from "./challenge"
import { mailReady, sharedThrottles } from "./challenge-server"
import { cleanCode, hashEmailCode, hashRecoveryCode, newEmailCode, newRecoveryCodes } from "./codes"
import { ruleCovers } from "./policy"
import { loadSignInSettings } from "./state-server"
import { matchTotp, newTotpSecret, totpUri } from "./totp"

// Turning two-factor on and off. Every change needs the current password, because a
// signed-in browser someone left open must not be enough; turning a method on also
// needs a code, so nobody is left with a method that doesn't work.

type Failed = { error: string }
type Done = { success: true }
type Confirmed = Done | { success: true; recoveryCodes: string[] }

const g = globalThis as unknown as { __hcEnrollThrottles?: Record<"password" | "code", ReturnType<typeof createLoginThrottle>> }
const LIMITS = { perEmail: 10, perIp: Infinity, windowMs: 15 * 60_000 }
const throttles = (g.__hcEnrollThrottles ??= { password: createLoginThrottle(LIMITS), code: createLoginThrottle(LIMITS) })

const PAUSED: Failed = { error: "Too many wrong tries. Wait 15 minutes, then try again." }
const WRONG_CODE: Failed = { error: "That code isn't right. Check that your phone's clock is set automatically, then try the next code." }
const WRONG_EMAIL_CODE: Failed = { error: "That code isn't right, or it has expired. You can ask for a new one." }
const NO_MAIL: Failed = { error: "HomeCenter can't send email. An admin can set up the mail server in Settings." }

/**
 * For every place that asks a signed-in person for their password. They share one limit:
 * a screen without it would let someone holding only the session guess the password.
 */
export async function confirmPassword(userId: string, password: unknown): Promise<"ok" | "wrong" | "paused"> {
  if (throttles.password.isBlocked(userId, userId)) return "paused"
  throttles.password.recordFailure(userId, userId)
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } })
  if (!user || typeof password !== "string" || !password || !(await bcrypt.compare(password, user.passwordHash))) return "wrong"
  throttles.password.recordSuccess(userId)
  return "ok"
}

/** What to show when it isn't right, or null when it is. */
export async function passwordError(userId: string, password: unknown): Promise<Failed | null> {
  const r = await confirmPassword(userId, password)
  return r === "ok" ? null : r === "paused" ? PAUSED : { error: "Your current password is not correct." }
}

const current = (userId: string) => prisma.twoFactor.findUnique({ where: { userId } })

/** New recovery codes as database writes, replacing any there were. */
function freshRecoveryCodes(userId: string) {
  const codes = newRecoveryCodes()
  return {
    codes,
    writes: [
      prisma.recoveryCode.deleteMany({ where: { userId } }),
      prisma.recoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })) }),
    ],
  }
}

export async function startApp(userId: string, password: unknown): Promise<Failed | { secret: string; uri: string }> {
  const denied = await passwordError(userId, password)
  if (denied) return denied
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })
  const secret = newTotpSecret()
  const pendingTotpEnc = encrypt(secret)
  await prisma.twoFactor.upsert({ where: { userId }, create: { userId, pendingTotpEnc }, update: { pendingTotpEnc } })
  return { secret, uri: totpUri(secret, user.email) }
}

export async function confirmApp(userId: string, code: unknown): Promise<Failed | Confirmed> {
  const row = await current(userId)
  const secret = row?.pendingTotpEnc ? decrypt(row.pendingTotpEnc) : null
  if (!row || !secret) return { error: "Start the setup again." }
  if (throttles.code.isBlocked(userId, userId)) return PAUSED
  throttles.code.recordFailure(userId, userId)
  const step = matchTotp(secret, cleanCode(code), new Date(), null)
  if (step === null) return WRONG_CODE
  throttles.code.recordSuccess(userId)

  const first = !row.totpSecretEnc && !row.emailEnabled
  const recovery = first ? freshRecoveryCodes(userId) : null
  await prisma.$transaction([
    prisma.twoFactor.update({ where: { userId }, data: { totpSecretEnc: row.pendingTotpEnc, totpLastStep: step, pendingTotpEnc: null } }),
    ...(recovery?.writes ?? []),
  ])
  return recovery ? { success: true, recoveryCodes: recovery.codes } : { success: true }
}

type Purpose = "ENABLE" | "CHANGE_EMAIL"
const context = (purpose: Purpose, userId: string, email: string) => `${purpose}:${userId}:${email}`

async function mailCode(userId: string, purpose: Purpose, email: string, name: string, what: string): Promise<Failed | Done> {
  if (!(await mailReady())) return NO_MAIL
  if (sharedThrottles.emailThrottle.isBlocked(userId, userId)) return { error: "Too many codes were emailed in the last hour. Try again later." }
  sharedThrottles.emailThrottle.recordFailure(userId, userId)
  const code = newEmailCode()
  try {
    await sendMail({ to: email, ...codeEmail(name, code, what) })
  } catch (error) {
    sharedThrottles.emailThrottle.undoFailure(userId, userId)
    console.error("[two-factor] could not send the code:", error instanceof Error ? error.message : error)
    return { error: "The email couldn't be sent. Check the address and the mail server." }
  }
  const data = { email, codeHash: hashEmailCode(code, context(purpose, userId, email)), failures: 0, expiresAt: new Date(Date.now() + EMAIL_CODE_MINUTES * 60_000) }
  await prisma.emailCode.upsert({ where: { userId_purpose: { userId, purpose } }, create: { userId, purpose, ...data }, update: data })
  return { success: true }
}

/** The address the code was sent to, or null. Each code works once and allows five wrong tries. */
async function claimMailedCode(userId: string, purpose: Purpose, input: unknown): Promise<string | null> {
  const where = { userId, purpose, failures: { lt: TICKET_TRIES }, expiresAt: { gt: new Date() } }
  // Counted before it is checked, like a sign-in try.
  if ((await prisma.emailCode.updateMany({ where, data: { failures: { increment: 1 } } })).count !== 1) return null
  const row = await prisma.emailCode.findUnique({ where: { userId_purpose: { userId, purpose } } })
  if (!row || row.codeHash !== hashEmailCode(cleanCode(input), context(purpose, userId, row.email))) return null
  return (await prisma.emailCode.deleteMany({ where: { id: row.id, codeHash: row.codeHash } })).count === 1 ? row.email : null
}

export async function startEmail(userId: string, password: unknown): Promise<Failed | Done> {
  const denied = await passwordError(userId, password)
  if (denied) return denied
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, name: true } })
  return mailCode(userId, "ENABLE", user.email, user.name, "turn on email codes")
}

export async function confirmEmail(userId: string, code: unknown): Promise<Failed | Confirmed> {
  const email = await claimMailedCode(userId, "ENABLE", code)
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } })
  if (!email || email !== user?.email) return WRONG_EMAIL_CODE
  const row = await current(userId)
  const recovery = !row?.totpSecretEnc && !row?.emailEnabled ? freshRecoveryCodes(userId) : null
  await prisma.$transaction([
    prisma.twoFactor.upsert({ where: { userId }, create: { userId, emailEnabled: true }, update: { emailEnabled: true } }),
    ...(recovery?.writes ?? []),
  ])
  return recovery ? { success: true, recoveryCodes: recovery.codes } : { success: true }
}

async function turnOff(userId: string, password: unknown, method: "app" | "email"): Promise<Failed | Done> {
  const denied = await passwordError(userId, password)
  if (denied) return denied
  const row = await current(userId)
  if (!row) return { success: true }
  const last = method === "app" ? !row.emailEnabled : !row.totpSecretEnc
  if (last) {
    const [user, settings] = await Promise.all([prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } }), loadSignInSettings()])
    if (ruleCovers(settings.requireTwoFactor, user.role)) return { error: "Two-factor is required for your account. Turn on the other method first." }
  }
  await prisma.$transaction([
    prisma.twoFactor.update({ where: { userId }, data: method === "app" ? { totpSecretEnc: null, totpLastStep: null, pendingTotpEnc: null } : { emailEnabled: false } }),
    ...(last ? [prisma.recoveryCode.deleteMany({ where: { userId } }), forgetComputers(userId)] : []),
  ])
  return { success: true }
}

export const disableApp = (userId: string, password: unknown) => turnOff(userId, password, "app")
export const disableEmail = (userId: string, password: unknown) => turnOff(userId, password, "email")

/** For an admin helping someone who is locked out. Their password still applies. */
export async function resetTwoFactor(userId: string): Promise<void> {
  const where = { userId }
  await prisma.$transaction([
    prisma.twoFactor.deleteMany({ where }),
    prisma.recoveryCode.deleteMany({ where }),
    prisma.signInTicket.deleteMany({ where }),
    prisma.emailCode.deleteMany({ where }),
    forgetComputers(userId),
  ])
}

export async function replaceRecoveryCodes(userId: string, password: unknown): Promise<Failed | Confirmed> {
  const denied = await passwordError(userId, password)
  if (denied) return denied
  const row = await current(userId)
  if (!row?.totpSecretEnc && !row?.emailEnabled) return { error: "Turn on two-factor first." }
  const { codes, writes } = freshRecoveryCodes(userId)
  await prisma.$transaction(writes)
  return { success: true, recoveryCodes: codes }
}

/**
 * With email codes on, the account's address also receives sign-in codes, so a new one
 * is used only once a code sent there comes back. The caller has checked the password.
 */
export async function startEmailChange(userId: string, email: string): Promise<Failed | Done> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } })
  if (!(await mailReady())) return { error: "HomeCenter can't send email to check the new address. Turn off email codes first, or fix the mail server." }
  return mailCode(userId, "CHANGE_EMAIL", email, user.name, "confirm your new email address")
}

export async function confirmEmailChange(userId: string, code: unknown): Promise<Failed | Done> {
  const email = await claimMailedCode(userId, "CHANGE_EMAIL", code)
  if (!email) return WRONG_EMAIL_CODE
  if (await emailTaken(email, userId)) return { error: "That email is already in use." }
  await prisma.user.update({ where: { id: userId }, data: { email } })
  return { success: true }
}
