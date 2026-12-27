import { prisma } from "@/lib/prisma"
import { decrypt } from "@/lib/secret-box"
import { secretState } from "./secret-check"
import { unreadableSecrets } from "./secret-notices"

const where = { id: "singleton" }

/** What admins need to be told about AUTH_SECRET. Carries names only, never a value. */
export async function loadSecretNotices(): Promise<{ publicSecret: boolean; unreadable: string[] }> {
  const [mail, llm, push, paperless, backup, apps, signIn] = await Promise.all([
    prisma.mailSettings.findUnique({ where, select: { passwordEnc: true } }),
    prisma.llmSettings.findUnique({ where, select: { apiKeyEnc: true } }),
    prisma.notificationSettings.findUnique({ where, select: { pushUrlEnc: true, pushTokenEnc: true } }),
    prisma.paperlessSettings.findUnique({ where, select: { apiTokenEnc: true } }),
    prisma.backupSettings.findUnique({ where, select: { protection: true, passphraseEnc: true } }),
    prisma.twoFactor.findMany({ where: { totpSecretEnc: { not: null } }, select: { totpSecretEnc: true } }),
    prisma.signInSettings.findUnique({ where, select: { googleSecretEnc: true } }),
  ])
  return {
    publicSecret: secretState(process.env.AUTH_SECRET) === "public",
    unreadable: unreadableSecrets(
      {
        mail: mail?.passwordEnc ?? null,
        llm: llm?.apiKeyEnc ?? null,
        pushUrl: push?.pushUrlEnc ?? null,
        pushToken: push?.pushTokenEnc ?? null,
        paperless: paperless?.apiTokenEnc ?? null,
        google: signIn?.googleSecretEnc ?? null,
        // Only matters while backups are protected by it.
        backup: backup?.protection === "PASSWORD" ? backup.passphraseEnc : null,
        apps: apps.map((a) => a.totpSecretEnc!),
      },
      decrypt,
    ),
  }
}
