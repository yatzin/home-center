import { loadMailConfig } from "@/lib/notifications/mail-config"
import { prisma } from "@/lib/prisma"
import { decrypt, encrypt } from "@/lib/secret-box"
import { originOf, redirectUri } from "./address"
import { BLOCK_TEXT, googleBlocks, googleFingerprint, type GoogleBlock } from "./availability"

const id = "singleton"

export type GoogleSettings = {
  enabled: boolean
  /** On, tested and nothing in the way. Everything that lets someone in checks this. */
  available: boolean
  clientId: string | null
  clientSecret: string | null
  hasSecret: boolean
  /** The public address without a path. */
  origin: string | null
  redirectUri: string | null
  /** Of the setup as it is now; null while part of it is missing. */
  fingerprint: string | null
  blocks: GoogleBlock[]
}

export async function loadGoogleSettings(openedAt: string | null = null): Promise<GoogleSettings> {
  const [row, { publicUrl }] = await Promise.all([prisma.signInSettings.findUnique({ where: { id } }), loadMailConfig()])
  const clientId = row?.googleClientId ?? null
  const clientSecret = row?.googleSecretEnc ? decrypt(row.googleSecretEnc) : null
  const blocks = googleBlocks({
    publicUrl, clientId, clientSecret, openedAt,
    authUrl: process.env.AUTH_URL || process.env.NEXTAUTH_URL || null,
    secretUnreadable: !!row?.googleSecretEnc && clientSecret === null,
    testedFingerprint: row?.googleTested ?? null,
  })
  const enabled = row?.googleEnabled ?? false
  return {
    enabled, blocks, clientId, clientSecret,
    available: enabled && blocks.length === 0,
    hasSecret: !!row?.googleSecretEnc,
    origin: originOf(publicUrl),
    redirectUri: publicUrl ? redirectUri(publicUrl) : null,
    fingerprint: publicUrl && clientId && clientSecret ? googleFingerprint({ publicUrl, clientId, clientSecret }) : null,
  }
}

export type GoogleSettingsView = Omit<GoogleSettings, "clientSecret" | "fingerprint">

/** For the Settings page: the secret never leaves the server. */
export async function googleSettingsView(openedAt: string): Promise<GoogleSettingsView> {
  const { enabled, available, clientId, hasSecret, origin, redirectUri, blocks } = await loadGoogleSettings(openedAt)
  return { enabled, available, clientId, hasSecret, origin, redirectUri, blocks }
}

type Result = { success: true } | { error: string }

const CLIENT_ID = /^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/

/** A blank secret keeps the one already saved. */
export async function saveGoogleClient(input: { clientId: unknown; clientSecret?: unknown }): Promise<Result> {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "")
  const googleClientId = text(input.clientId)
  const secret = text(input.clientSecret)
  if (!CLIENT_ID.test(googleClientId)) return { error: "That isn't a client ID. It ends in .apps.googleusercontent.com." }
  if (CLIENT_ID.test(secret)) return { error: "That is a client ID, not the client secret. The secret usually starts with GOCSPX-." }
  if (/\s/.test(secret) || secret.length > 500) return { error: "That isn't a client secret. Copy it from Google again." }
  const data = { googleClientId, ...(secret ? { googleSecretEnc: encrypt(secret) } : {}) }
  await prisma.signInSettings.upsert({ where: { id }, create: { id, ...data }, update: data })
  return { success: true }
}

export async function setGoogleEnabled(on: boolean): Promise<Result> {
  if (on) {
    const [first] = (await loadGoogleSettings()).blocks
    if (first) return { error: BLOCK_TEXT[first] }
  }
  await prisma.signInSettings.upsert({ where: { id }, create: { id, googleEnabled: on }, update: { googleEnabled: on } })
  return { success: true }
}

/** Remembers that a setup works. False when it was changed after the test began. */
export async function recordGoogleTest(fingerprint: string): Promise<boolean> {
  if ((await loadGoogleSettings()).fingerprint !== fingerprint) return false
  await prisma.signInSettings.update({ where: { id }, data: { googleTested: fingerprint } })
  return true
}
