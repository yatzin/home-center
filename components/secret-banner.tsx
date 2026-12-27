import Link from "next/link"
import { AlertTriangle, ShieldAlert } from "lucide-react"
import { AUTHENTICATOR_APPS } from "@/lib/install/secret-notices"
import { loadSecretNotices } from "@/lib/install/secret-notices-server"

/** Admin-only warnings about AUTH_SECRET. They can't be dismissed: each goes away once it's fixed. */
export async function SecretBanner() {
  const { publicSecret, unreadable } = await loadSecretNotices()
  const settings = <Link href="/settings" className="underline underline-offset-2">Settings</Link>
  return (
    <>
      {publicSecret && (
        <div role="alert" className="mb-7 flex gap-3 rounded-lg border border-destructive/50 bg-destructive/10 p-4 text-sm">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
          <div className="min-w-0 space-y-2">
            <p className="font-medium text-destructive">
              This HomeCenter uses a signing key that was published online. Someone could use it to get into accounts or read saved passwords.
            </p>
            <p>Copy these steps somewhere first: this message goes away once the key changes, before you reach the last two.</p>
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                In {settings} → Data &amp; backups, turn on protection and make a backup. A backup without protection keeps your records and files
                but loses saved passwords and keys.
              </li>
              <li>
                If you use two-factor, have a recovery code ready. Changing the key signs you out, and app and email codes may not work until the
                backup is restored. Without one, use <code className="break-all">npm run two-factor:reset -- you@example.com</code> on the server.
              </li>
              <li>Generate a new key: <code className="break-all">openssl rand -base64 32</code></li>
              <li>
                Set it as <code>AUTH_SECRET</code> in your compose file and run <code>docker compose up -d</code> (in Portainer, redeploy the
                stack). A plain restart keeps the old key.
              </li>
              <li>Restore the backup straight away. Anything added after the backup is lost.</li>
              <li>If you protect backups with a password, set that password again.</li>
            </ol>
          </div>
        </div>
      )}
      {unreadable.length > 0 && (
        <div role="alert" className="mb-7 flex gap-3 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <p>
              Some saved passwords can&apos;t be read, usually because <code>AUTH_SECRET</code> changed. Enter these again in {settings}:{" "}
              <span className="font-medium">{unreadable.join(", ")}</span>.
            </p>
            <p>If you just made a protected backup to change the key, restore that now instead. Then set the backup password again if you use one.</p>
            {unreadable.includes(AUTHENTICATOR_APPS) && (
              <p>People using an authenticator app can sign in with a recovery code, then set the app up again in Settings → Sign-in.</p>
            )}
            {unreadable.includes("Backup password") && <p>Password-protected backups fail until you set the backup password again.</p>}
          </div>
        </div>
      )}
    </>
  )
}
