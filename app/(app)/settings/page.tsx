import { auth } from "@/auth"
import { TwoFactorCard } from "@/components/settings/sign-in/two-factor-card"
import { RememberedComputers } from "@/components/settings/sign-in/remembered-computers"
import { SignInPolicy } from "@/components/settings/sign-in/sign-in-policy"
import { GoogleConnection } from "@/components/settings/sign-in/google-connection"
import { GoogleSetup } from "@/components/settings/sign-in/google-setup"
import { openedAt } from "@/lib/google/auth"
import { settingsMessage } from "@/lib/google/results"
import { googleSettingsView } from "@/lib/google/settings-server"
import { BROWSER_COOKIE } from "@/lib/known-browser"
import { listRemembered } from "@/lib/known-browser-server"
import { mailReady } from "@/lib/two-factor/challenge-server"
import { loadSignInSettings, loadTwoFactorState } from "@/lib/two-factor/state-server"
import { prisma } from "@/lib/prisma"
import { redirect } from "next/navigation"
import { UserManagement } from "@/components/settings/user-management"
import { EmailPreferences } from "@/components/settings/email-preferences"
import { NotificationRecipients } from "@/components/settings/notification-recipients"
import { RepeatPreferences } from "@/components/settings/repeat-preferences"
import { MailSettings } from "@/components/settings/mail-settings"
import { NotificationSchedule } from "@/components/settings/notification-schedule"
import { PushSettings } from "@/components/settings/push-settings"
import { loadNotificationConfig } from "@/lib/notifications/notification-settings"
import { effectiveInterval } from "@/lib/notifications/interval"
import { LlmSettings } from "@/components/settings/llm-settings"
import { loadMailConfig, SETTINGS_ID } from "@/lib/notifications/mail-config"
import { isMailConfigured } from "@/lib/notifications/mailer"
import { loadLlmConfig, loadLlmStatus } from "@/lib/llm/config"
import { cookies, headers } from "next/headers"
import { PLACEMENTS, readPlacement } from "@/lib/placement"
import { PlacementSettings } from "@/components/settings/placement-settings"
import { assistantShown, isLlmReady, parseExtraBody } from "@/lib/llm/settings-schema"
import { DocumentSettings } from "@/components/settings/document-settings"
import { CaptureSettings } from "@/components/settings/capture-settings"
import { loadCaptureParser } from "@/lib/capture-server"
import { loadDocumentSettings } from "@/lib/documents/settings"
import { documentIndexStats } from "@/lib/documents/indexer-server"
import { loadModelStatus } from "@/lib/documents/embed/server"
import { SettingsNav } from "@/components/settings/settings-nav"
import { FeatureSettings } from "@/components/settings/feature-settings"
import { RegionalSettingsForm } from "@/components/settings/regional-settings"
import { loadRegionalSettings } from "@/lib/regional-server"
import { CategorySettings } from "@/components/settings/category-settings"
import { loadCategories } from "@/lib/categories-server"
import { loadFeatures, loadPropertyEquipmentCostsEnabled, loadPropertyFilterEnabled } from "@/lib/features-server"
import { DataSettings } from "@/components/settings/data/data-settings"
import { loadBackupOverview } from "@/lib/backup/overview-server"
import { PaperlessSettings } from "@/components/settings/paperless-settings"
import { loadPaperlessSettingsView } from "@/lib/paperless/config"
import { resolveSection, visibleSections, type SettingsSectionId } from "@/lib/settings-sections"

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; google?: string | string[] }>
}) {
  const session = await auth()
  if (!session) redirect("/login")

  const isAdmin = session.user.role === "ADMIN"
  const sections = visibleSections(isAdmin)
  const { tab, google } = await searchParams
  const section = resolveSection(tab, isAdmin)
  // How a trip to Google ended.
  const googleMessage = settingsMessage(google)
  const is = (id: SettingsSectionId) => section.id === id

  // Every account reaches Settings: email cadence is a personal preference, so
  // gating the whole page on ADMIN would leave ordinary users unable to turn
  // their own mail off. resolveSection keeps the admin-only sections from
  // non-admins, and only the open section's data is loaded.
  const [me, users, recipients, mail, storedMail, llm, docs, features, capture, appearance, backup, regional, notify, propertyFilterEnabled, propertyEquipmentCostsEnabled, paperless, signInSection] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.user.id },
      select: { emailDigest: true, email: true, receivesNotifications: true, notificationRepeat: true },
    }),
    // Only what the table shows: the rows are sent to the browser, so no password hashes.
    is("users")
      ? prisma.user.findMany({ select: { id: true, name: true, email: true, role: true, mustResetPassword: true, twoFactor: { select: { totpSecretEnc: true, emailEnabled: true } }, google: { select: { userId: true } } }, orderBy: { createdAt: "asc" } })
          // Only whether it is on: the stored secret stays here.
          .then((rows) => rows.map(({ twoFactor: t, google: g, ...u }) => ({ ...u, twoFactor: !!t?.totpSecretEnc || !!t?.emailEnabled, google: !!g })))
      : Promise.resolve([]),
    is("notifications") && isAdmin
      ? prisma.user.findMany({
          select: { id: true, name: true, email: true, role: true, receivesNotifications: true },
          orderBy: { name: "asc" },
        })
      : Promise.resolve([]),
    is("notifications") || is("mail") ? loadMailConfig() : Promise.resolve(null),
    is("mail") ? prisma.mailSettings.findUnique({ where: { id: SETTINGS_ID } }) : Promise.resolve(null),
    is("assistant") ? loadLlmConfig() : Promise.resolve(null),
    is("documents")
      ? Promise.all([loadDocumentSettings(), documentIndexStats(), loadModelStatus()])
      : is("assistant")
        ? loadDocumentSettings().then((d) => [d, null, null] as const)
        : Promise.resolve(null),
    is("features") || is("assistant") ? loadFeatures() : Promise.resolve(null),
    is("documents")
      ? Promise.all([loadCaptureParser(), loadLlmConfig()]).then(([mode, c]) => ({ mode, llmReady: isLlmReady(c) }))
      : Promise.resolve(null),
    is("appearance")
      ? Promise.all([loadLlmStatus(), cookies()]).then(([s, jar]) => ({
          assistant: readPlacement("assistant", jar.get(PLACEMENTS.assistant.cookie)?.value),
          intake: readPlacement("intake", jar.get(PLACEMENTS.intake.cookie)?.value),
          // Same rule as the layout.
          assistantShown: assistantShown(s),
        }))
      : Promise.resolve(null),
    is("data") ? loadBackupOverview() : Promise.resolve(null),
    is("regional") ? loadRegionalSettings() : Promise.resolve(null),
    // Everyone sees how often checks run (it decides how noisy repeat reminders are);
    // admins also get the schedule and push cards.
    is("notifications")
      ? Promise.all([
          loadNotificationConfig(),
          prisma.notificationSettings.findUnique({ where: { id: "singleton" }, select: { intervalMinutes: true } }),
          isAdmin ? prisma.user.count({ where: { receivesNotifications: true, notificationRepeat: "UNTIL_DISMISSED" } }) : Promise.resolve(0),
        ])
      : Promise.resolve(null),
    is("features") ? loadPropertyFilterEnabled() : Promise.resolve(false),
    is("features") ? loadPropertyEquipmentCostsEnabled() : Promise.resolve(true),
    is("paperless") ? loadPaperlessSettingsView() : Promise.resolve(null),
    is("sign-in")
      ? Promise.all([
          loadTwoFactorState(session.user.id),
          cookies().then((jar) => listRemembered(session.user.id, jar.get(BROWSER_COOKIE)?.value ?? null)),
          mailReady(),
          isAdmin ? loadSignInSettings() : null,
          isAdmin ? prisma.backupSettings.findUnique({ where: { id: "singleton" }, select: { protection: true } }).then((b) => (b?.protection ?? "NONE") === "NONE") : false,
          headers().then((h) => googleSettingsView(openedAt(h))),
          prisma.googleConnection.findUnique({ where: { userId: session.user.id }, select: { email: true } }),
        ])
      : Promise.resolve(null),
  ])
  // A signed-in session whose user row is gone — the demo seeder wipes users,
  // so a cookie from before it survives the account it points at. Redirecting
  // to /login would bounce straight back here: proxy.ts sends anyone holding a
  // valid session away from /login, so the two would ping-pong and Settings
  // would look like it "goes to the dashboard". Say what's wrong instead.
  if (!me) {
    return (
      <div className="space-y-4 max-w-3xl">
        <h1 className="font-heading text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-muted-foreground">
          The account you&apos;re signed in as no longer exists. Sign out from the menu in the top
          right, then sign in again.
        </p>
      </div>
    )
  }

  // The address bar keeps the result, so drop one that has since been acted on.
  const googleView = signInSection?.[5]
  const staleGoogle =
    (google === "tested" && (googleView?.enabled || googleView?.blocks.includes("not-tested"))) || (google === "connected" && !signInSection?.[6])

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <h1 className="font-heading text-2xl font-semibold">Settings</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">{section.description}</p>
      </div>

      {/* One shrinkable column on phones: an implicit auto column grew to the tab strip's width and pushed the page sideways. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[12.5rem_minmax(0,1fr)]">
        {sections.length > 1 && (
          <aside className="md:sticky md:top-0 md:self-start">
            <SettingsNav sections={sections} active={section.id} />
          </aside>
        )}

        <div className={sections.length > 1 ? "min-w-0 max-w-3xl" : "min-w-0 max-w-3xl md:col-span-2"}>
          {is("notifications") && mail && (
            <div className="space-y-6">
              <EmailPreferences
                digest={me.emailDigest}
                email={me.email}
                mailConfigured={isMailConfigured(mail)}
                receivesNotifications={me.receivesNotifications}
              />
              <RepeatPreferences repeat={me.notificationRepeat} intervalMinutes={notify?.[0].interval.minutes ?? 360} />
              {isAdmin && <NotificationRecipients users={recipients} currentUserId={session.user.id} />}
              {isAdmin && notify && (
                <>
                  <NotificationSchedule
                    savedMinutes={notify[1]?.intervalMinutes?.toString() ?? ""}
                    effectiveMinutes={notify[0].interval.minutes}
                    fallbackMinutes={effectiveInterval(null, process.env.NOTIFY_INTERVAL_MINUTES).minutes}
                    source={notify[0].interval.source}
                    untilDismissedPeople={notify[2]}
                    debugLogging={notify[0].debug}
                  />
                  <PushSettings
                    // The URL and token are never sent, only whether they're stored.
                    initial={{ enabled: notify[0].push.enabled, type: notify[0].push.type, chatId: notify[0].push.target.chatId ?? "" }}
                    hasStoredUrl={notify[0].push.hasUrl}
                    hasStoredToken={notify[0].push.hasToken}
                    unreadable={notify[0].push.unreadable}
                    lastError={notify[0].push.lastError}
                    lastOk={notify[0].push.lastOkAt ? notify[0].push.lastOkAt.toLocaleString() : null}
                    intervalMinutes={notify[0].interval.minutes}
                  />
                </>
              )}
            </div>
          )}

          {is("appearance") && appearance && (
            <div className="space-y-6">
              <PlacementSettings
                prefKey="intake"
                title="Intake"
                description="Where Intake, with its count of receipts to review, sits. Saved for this browser only."
                initial={appearance.intake}
              />
              <PlacementSettings
                prefKey="assistant"
                title="Assistant button"
                description={
                  "Where the button that opens the assistant sits. Saved for this browser only." +
                  (appearance.assistantShown ? "" : " The assistant is currently hidden, so neither shows.")
                }
                initial={appearance.assistant}
              />
            </div>
          )}

          {is("sign-in") && signInSection && (
            <div className="space-y-6">
              {googleMessage && !staleGoogle && (
                <p role="status" className={`rounded-lg border px-4 py-3 text-sm ${googleMessage.good ? "border-emerald-600/40 bg-emerald-600/10" : "border-amber-500/50 bg-amber-500/10"}`}>{googleMessage.text}</p>
              )}
              <TwoFactorCard state={signInSection[0]} email={me.email} mailReady={signInSection[2]} backupsUnprotected={signInSection[4]} />
              <RememberedComputers computers={signInSection[1]} />
              {(signInSection[5].available || signInSection[6]) && <GoogleConnection email={signInSection[6]?.email ?? null} available={signInSection[5].available} />}
              {signInSection[3] && <SignInPolicy initial={signInSection[3]} />}
              {isAdmin && <GoogleSetup view={signInSection[5]} backupsUnprotected={signInSection[4]} />}
            </div>
          )}

          {is("features") && features &&<FeatureSettings initial={{ healthEnabled: features.health, roomsEnabled: features.rooms, equipmentTabEnabled: features.equipmentTab, propertyFilterEnabled, propertyEquipmentCostsEnabled }} />}

          {is("categories") && <CategorySettings defs={await loadCategories()} />}

          {is("regional") && regional && <RegionalSettingsForm initial={regional} />}

          {is("mail") && mail && (
            <MailSettings
              // Seeded from the resolved config so the form shows what is actually
              // in effect, whether that came from Settings or the environment. The
              // password is never sent — only whether one is stored.
              initial={{
                host: mail.host ?? "",
                port: String(mail.port),
                username: mail.username ?? "",
                secure: storedMail?.secure == null ? "auto" : String(storedMail.secure),
                fromAddress: mail.from,
                digestHour: String(mail.digestHour),
                publicUrl: mail.publicUrl ?? "",
              }}
              sources={mail.sources}
              hasStoredPassword={Boolean(storedMail?.passwordEnc)}
              passwordUnreadable={mail.passwordUnreadable}
              configured={isMailConfigured(mail)}
              dryRun={mail.dryRun}
            />
          )}

          {is("assistant") && llm && (
            <LlmSettings
              // The key itself is never sent — only whether one is stored.
              initial={{
                enabled: llm.enabled,
                hidden: llm.hidden,
                baseUrl: llm.baseUrl ?? "",
                model: llm.model ?? "",
                temperature: llm.temperature?.toString() ?? "",
                maxTokens: llm.maxTokens?.toString() ?? "",
                systemPrompt: llm.systemPrompt ?? "",
                timeoutSeconds: llm.timeoutSeconds?.toString() ?? "",
                maxToolRounds: llm.maxToolRounds?.toString() ?? "",
                extraBody: llm.extraBody ? JSON.stringify(parseExtraBody(llm.extraBody), null, 2) : "",
                documentsEnabled: llm.documentsEnabled,
                healthDocumentsEnabled: llm.healthDocumentsEnabled,
              }}
              indexingEnabled={docs?.[0].indexingEnabled ?? true}
              healthEnabled={features?.health ?? true}
              hasStoredKey={llm.hasStoredKey}
              keyUnreadable={llm.keyUnreadable}
              ready={isLlmReady(llm)}
            />
          )}

          {is("documents") && docs && docs[1] !== null && docs[2] !== null && (
            <div className="space-y-6">
              <DocumentSettings
                initial={{
                  indexingEnabled: docs[0].indexingEnabled,
                  ocrEnabled: docs[0].ocrEnabled,
                  semanticEnabled: docs[0].semanticEnabled,
                  lowMemoryMode: docs[0].lowMemoryMode,
                }}
                stats={docs[1]}
                models={docs[2]}
              />
              {capture && <CaptureSettings initial={capture.mode} llmReady={capture.llmReady} />}
            </div>
          )}

          {is("data") && backup && <DataSettings initial={backup} />}

          {is("paperless") && paperless && (
            <PaperlessSettings
              // The token is never sent, only whether one is stored.
              initial={{
                enabled: paperless.enabled,
                baseUrl: paperless.baseUrl,
                access: paperless.access,
                schedule: paperless.schedule,
                time: paperless.time,
                weekday: paperless.weekday,
              }}
              hasStoredToken={paperless.hasStoredToken}
              tokenUnreadable={paperless.tokenUnreadable}
              lastCheckedAt={paperless.lastCheckedAt ? paperless.lastCheckedAt.toISOString() : null}
              lastCheckSummary={paperless.lastCheckSummary}
              lastCheckError={paperless.lastCheckError}
            />
          )}

          {is("users") && <UserManagement users={users} currentUserId={session.user.id} />}
        </div>
      </div>
    </div>
  )
}
