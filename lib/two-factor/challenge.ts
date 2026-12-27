import type { SignedInUser } from "@/lib/auth-credentials"
import type { LoginThrottle } from "@/lib/login-throttle"
import { cleanCode, hashEmailCode, hashRecoveryCode, hashTicketToken, newEmailCode, newTicketToken } from "./codes"
import { matchTotp } from "./totp"

// What happens between a correct password and a session. A protected account gets a
// ticket, which is worth nothing until a code completes it.

export const TICKET_MINUTES = 10
export const EMAIL_CODE_MINUTES = 10
export const TICKET_TRIES = 5
export const CODE_LIMITS = { perEmail: 10, perIp: Infinity, windowMs: 15 * 60_000 }
export const CODE_EMAIL_LIMITS = { perEmail: 5, perIp: Infinity, windowMs: 60 * 60_000 }

export type CodeMethod = "app" | "email" | "recovery"

/** `app` is the secret, or "unreadable" when it is on but can't be decrypted, or null when off. */
export type Methods = { app: { secret: string; lastStep: number | null } | "unreadable" | null; email: boolean }

export type Ticket = {
  id: string
  sessionVersion: number
  expiresAt: Date
  emailCodeHash: string | null
  emailCodeExpiresAt: Date | null
  user: SignedInUser
}

/** The one thing a correct code uses up. */
export type Claim = { kind: "app"; step: number } | { kind: "email"; codeHash: string } | { kind: "recovery"; codeHash: string }

export type ChallengeDeps = {
  methods(userId: string): Promise<Methods>
  /** Also clears out expired tickets and codes. */
  createTicket(t: { userId: string; tokenHash: string; sessionVersion: number; expiresAt: Date }, now: Date): Promise<void>
  findTicket(tokenHash: string): Promise<Ticket | null>
  /** Counts a try and returns the total, or null when the ticket has none left. Atomic. */
  reserveTry(ticketId: string): Promise<number | null>
  deleteTicket(ticketId: string): Promise<void>
  /** Uses up the ticket and the code together. False, changing nothing, unless both were still there. */
  complete(ticketId: string, userId: string, claim: Claim): Promise<boolean>
  storeEmailCode(ticketId: string, codeHash: string, expiresAt: Date): Promise<void>
  mailReady(): Promise<boolean>
  send(message: { to: string; subject: string; text: string; html: string }): Promise<void>
  now(): Date
  codeThrottle: LoginThrottle
  emailThrottle: LoginThrottle
}

export async function afterPassword(
  user: Pick<SignedInUser, "id" | "sessionVersion">,
  remembered: boolean,
  deps: ChallengeDeps
): Promise<{ status: "signed-in" } | { status: "code"; ticket: string }> {
  const methods = await deps.methods(user.id)
  if ((!methods.app && !methods.email) || remembered) return { status: "signed-in" }
  const ticket = newTicketToken()
  const now = deps.now()
  await deps.createTicket(
    { userId: user.id, tokenHash: hashTicketToken(ticket), sessionVersion: user.sessionVersion, expiresAt: new Date(now.getTime() + TICKET_MINUTES * 60_000) },
    now
  )
  return { status: "code", ticket }
}

/** The ticket if it can still be completed: not expired, and the password hasn't changed since. */
export async function liveTicket(token: string | null, deps: Pick<ChallengeDeps, "findTicket" | "now">): Promise<Ticket | null> {
  const ticket = token ? await deps.findTicket(hashTicketToken(token)) : null
  if (!ticket || ticket.expiresAt <= deps.now() || ticket.sessionVersion !== ticket.user.sessionVersion) return null
  return ticket
}

export type CodeResult =
  | { status: "ok"; user: SignedInUser }
  | { status: "wrong"; left: number }
  | { status: "expired" | "paused" | "unavailable" }

export async function checkCode(input: { ticket: string | null; method: CodeMethod; code: unknown }, deps: ChallengeDeps): Promise<CodeResult> {
  const ticket = await liveTicket(input.ticket, deps)
  if (!ticket) return { status: "expired" }
  const userId = ticket.user.id

  const methods = await deps.methods(userId)
  if (input.method === "app" && (!methods.app || methods.app === "unreadable")) return { status: "unavailable" }
  if (input.method === "email" && !methods.email) return { status: "unavailable" }

  if (deps.codeThrottle.isBlocked(userId, userId)) return { status: "paused" }
  // Both counts go up before the check, so many tries sent at once can't share one.
  deps.codeThrottle.recordFailure(userId, userId)
  const tries = await deps.reserveTry(ticket.id)
  if (tries === null) return { status: "expired" }

  const claim = claimFor(input.method, cleanCode(input.code), ticket, methods, deps.now())
  if (claim && (await deps.complete(ticket.id, userId, claim))) {
    deps.codeThrottle.recordSuccess(userId)
    return { status: "ok", user: ticket.user }
  }

  if (tries >= TICKET_TRIES) {
    await deps.deleteTicket(ticket.id)
    return { status: "expired" }
  }
  return { status: "wrong", left: TICKET_TRIES - tries }
}

function claimFor(method: CodeMethod, code: string, ticket: Ticket, methods: Methods, now: Date): Claim | null {
  if (!code) return null
  if (method === "recovery") return { kind: "recovery", codeHash: hashRecoveryCode(code) }
  if (method === "app") {
    if (!methods.app || methods.app === "unreadable") return null
    const step = matchTotp(methods.app.secret, code, now, methods.app.lastStep)
    return step === null ? null : { kind: "app", step }
  }
  const codeHash = hashEmailCode(code, ticket.id)
  const live = ticket.emailCodeHash === codeHash && !!ticket.emailCodeExpiresAt && ticket.emailCodeExpiresAt > now
  return live ? { kind: "email", codeHash } : null
}

export type SendResult = "sent" | "limited" | "expired" | "unavailable"

export async function sendSignInCode(token: string | null, deps: ChallengeDeps): Promise<SendResult> {
  const ticket = await liveTicket(token, deps)
  if (!ticket) return "expired"
  const { id, email, name } = ticket.user
  if (!(await deps.methods(id)).email || !(await deps.mailReady())) return "unavailable"
  if (deps.emailThrottle.isBlocked(id, id)) return "limited"
  deps.emailThrottle.recordFailure(id, id)

  const code = newEmailCode()
  try {
    await deps.send({ to: email, ...codeEmail(name, code, "sign in to HomeCenter") })
  } catch (error) {
    deps.emailThrottle.undoFailure(id, id) // nothing was sent, so it doesn't use up one of theirs
    console.error("[two-factor] could not send the code:", error instanceof Error ? error.message : error)
    return "unavailable"
  }
  await deps.storeEmailCode(ticket.id, hashEmailCode(code, ticket.id), new Date(deps.now().getTime() + EMAIL_CODE_MINUTES * 60_000))
  return "sent"
}

/** The code stays out of the subject, which phones show on the lock screen. */
export function codeEmail(name: string | null, code: string, purpose: string) {
  const safeName = name?.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  const expiry = `It works once and expires in ${EMAIL_CODE_MINUTES} minutes.`
  const warning = "If you didn't ask for this, someone may know your password. Change it, and don't share this code."
  return {
    subject: "Your HomeCenter code",
    text: [name ? `Hi ${name},` : "Hi,", "", `Your code to ${purpose}: ${code}`, "", expiry, warning].join("\n"),
    html: `<p>${safeName ? `Hi ${safeName},` : "Hi,"}</p><p>Your code to ${purpose}:</p><p style="font-size:24px;letter-spacing:4px"><b>${code}</b></p><p>${expiry}</p><p>${warning}</p>`,
  }
}
