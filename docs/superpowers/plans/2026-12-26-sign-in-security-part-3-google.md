# Sign-in Security Part 3 (Google Sign-in) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can set up, test and switch on "Sign in with Google" from Settings; each person connects their own Google account; password sign-in always stays.

**Architecture:** Google gets its own next-auth instance, built per request inside `/api/auth/signin/google` and `/api/auth/callback/google` only. It shares the session cookie, secret and `jwt`/`session` callbacks with the existing instance, so the rest of the app doesn't change and ordinary session reads never touch Google settings. A short-lived signed cookie, the *intent*, says whether a round trip is a test, a connection or a sign-in.

**Tech Stack:** next-auth 5 beta (its Google provider), Prisma 7 on SQLite, Vitest, `jose` in tests only. No new runtime dependency.

**Spec:** `docs/superpowers/specs/2026-12-26-sign-in-security-design.md`, Part 3 and "Backup and restore".

**Change from the spec:** it suggested one next-auth instance with a function as its config. That function gets no request during ordinary session reads, so it couldn't tell when Google settings are needed. A separate instance gives the same behaviour without that cost.

## Global Constraints

- Leave commits to the owner. No AI attribution anywhere. Applies to subagents too.
- Never open or write `prod/` or `prod.db`. Confirm `DATABASE_URL` points at a scratch file before any Prisma command.
- Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code (`AGENTS.md`).
- **Updating changes nothing by default:** Google is off, no button is shown, nobody is signed out.
- Match by Google's permanent account ID (`sub`) only, never by email. Never create an account.
- One Google account per user, and one user per Google account.
- Google sign-in works only while the switch is on **and** the tested fingerprint matches the current address, client ID and secret. This is checked at the start and again in the callback.
- Google sign-in skips the code. It never skips a forced password change or a required two-factor setup.
- Only `openid email profile` is requested. Google's tokens are never stored.
- The client secret is encrypted at rest, never logged, and never sent to the browser.
- When something is broken (secret unreadable, Google unreachable), Google sign-in fails with a reason and password sign-in still works.

## Review Focus

1. A connect or test started in one tab, then a sign-in in another: the callback does only what the latest intent says. (Task 4)
2. Someone cancels on Google's page: they come back to a plain message, not a generic error page. (Task 4)
3. The admin changes the public address or `AUTH_URL` after enabling: the button disappears and Settings says to test again. (Task 2)
4. A person is signed out, reset or deleted between starting to connect and coming back: nothing is connected. (Task 5)
5. The site is opened at its LAN address while Google is set up for the domain: Settings and the sign-in page don't send them into a failing round trip. (Tasks 2 and 5)

## Files

| File | Responsibility |
|---|---|
| `lib/google/address.ts` | Whether an address can be used with Google, and why not |
| `lib/google/availability.ts` | The setup checklist, blocking reasons, fingerprint |
| `lib/google/intent.ts` | Signing and reading the intent cookie |
| `lib/google/settings-server.ts` | Loading and saving the admin settings |
| `lib/google/connect-server.ts` | Connecting, disconnecting, finding a user by Google ID |
| `lib/google/auth.ts` | The Google next-auth instance and its callback rules |
| `lib/auth-claims-server.ts` | The `jwt` and `session` callbacks, moved out of `auth.ts` so both instances share them |
| `lib/actions/google.ts` | Server actions |
| `app/api/google/result/route.ts` | Where every round trip ends; sends people on with a message |
| `components/settings/sign-in/google-*.tsx` | Admin setup card and personal connect card |

---

### Task 1: Address and availability rules

**Files:** Create `lib/google/address.ts`, `lib/google/availability.ts`, each with a test.

**Interfaces (Produces):**
- `type AddressProblem = "missing" | "http" | "ip" | "single-word" | "local-name"`
- `addressProblem(publicUrl: string | null): AddressProblem | null`
- `redirectUri(publicUrl: string): string`: origin plus `/api/auth/callback/google`
- `googleFingerprint(i: { publicUrl: string; clientId: string; clientSecret: string }): string`: HMAC-SHA256 keyed by the client secret, over the origin and client ID
- `type GoogleBlock = AddressProblem | "auth-url-differs" | "opened-elsewhere" | "no-client-id" | "no-secret" | "secret-unreadable" | "not-tested"`
- `googleBlocks(i: { publicUrl; authUrl; openedAt; clientId; clientSecret; secretUnreadable; testedFingerprint }): GoogleBlock[]`, in setup order. `openedAt` is null where it doesn't apply.
- `BLOCK_TEXT: Record<GoogleBlock, string>`, one plain sentence each, saying what to do

- [ ] **Step 1: Write failing tests**
  - refused: null, `http://home.example.com`, `https://192.168.1.5`, `https://[fd00::1]`, `https://nas`, and `https://x.local`, `.lan`, `.internal`, `.home.arpa`
  - allowed: `https://home.example.com`, `https://home.example.com:8443`, `http://localhost:3000`
  - `auth-url-differs` compares origins, so a trailing slash is not a difference; an unset `AUTH_URL` is fine
  - the fingerprint changes with each of address, client ID and secret, and `not-tested` follows
  - everything right gives `[]`; `BLOCK_TEXT` covers every reason
- [ ] **Step 2:** Run `npx vitest run lib/google`. Expected: FAIL, modules missing.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Rerun. Expected: PASS.

### Task 2: Data and admin settings

**Files:** Modify `prisma/schema.prisma`; create the migration, `lib/google/settings-server.ts` and its test.

**Data:**
- `SignInSettings` gains `googleEnabled Boolean @default(false)`, `googleClientId String?`, `googleSecretEnc String?`, `googleTested String?` (the fingerprint)
- New `GoogleConnection`: `userId` (primary key, cascade on delete), `googleId` (unique), `email` (display only), `connectedAt`

**Interfaces (Produces):**
- `loadGoogleSettings(openedAt?: string): Promise<{ enabled: boolean; available: boolean; clientId: string | null; clientSecret: string | null; hasSecret: boolean; redirectUri: string | null; blocks: GoogleBlock[] }>`. `available` is enabled with no blocks.
- `googleSettingsView(openedAt: string)`: the same without `clientSecret`, for the browser
- `saveGoogleClient(i: { clientId: string; clientSecret?: string })`: a blank secret keeps the stored one
- `setGoogleEnabled(on: boolean): Promise<{ success: true } | { error: string }>`: refuses to turn on while anything blocks; turning off always works
- `recordGoogleTest(fingerprint: string): Promise<boolean>`: false if settings changed since the test began

- [ ] **Step 1: Write failing tests** on a scratch database, as in `lib/two-factor/enroll-server.test.ts`: the migration leaves an existing settings row unchanged with Google off; the secret is not stored readably and is missing from the view; changing the client ID, secret or public address makes `available` false and restoring the value makes it true; an unreadable secret blocks; `recordGoogleTest` rejects a stale fingerprint; turning on is refused before a test.
- [ ] **Step 2:** Create the migration with `prisma migrate dev --create-only` against a scratch `DATABASE_URL`. Check it only adds columns and one table.
- [ ] **Step 3:** Implement and rerun `npx vitest run lib/google`. Expected: PASS.

### Task 3: Connections

**Files:** Create `lib/google/connect-server.ts` and its test.

**Interfaces (Produces):**
- `connectGoogle(userId: string, google: { id: string; email: string }): Promise<"connected" | "taken" | "has-other">`; repeating the same connection is `"connected"`
- `userForGoogle(googleId: string): Promise<{ id: string; sessionVersion: number } | null>`
- `disconnectGoogle(userId: string): Promise<void>`: deletes the row and raises `sessionVersion`, in one transaction

- [ ] **Step 1: Write failing tests:** a Google account already used by someone else is `"taken"`, including two people connecting it at the same moment; a second Google account for one user is `"has-other"`; a matching email alone finds nobody; disconnecting ends sessions; deleting a user frees the Google account; an admin password reset (`resetUserPassword`) disconnects Google, while changing your own password keeps it.
- [ ] **Step 2:** Implement and rerun. Expected: PASS.

### Task 4: The round trip

**Files:** Create `lib/google/intent.ts`, `lib/google/auth.ts`, `lib/auth-claims-server.ts`, `app/api/google/result/route.ts` and tests; modify `auth.ts`, `app/api/auth/[...nextauth]/route.ts`, `proxy.ts`, `lib/security-headers.ts`.

**Interfaces (Produces):**
- `type GoogleIntent = { purpose: "sign-in" } | { purpose: "test" | "connect"; userId: string; sessionVersion: number; fingerprint: string }`
- `sealIntent(i: GoogleIntent, now: Date): string`, `openIntent(value: string | null, now: Date): GoogleIntent | null`: HMAC with a key derived from `AUTH_SECRET`, valid 10 minutes
- `startGoogle(i: GoogleIntent): Promise<never>`: sets cookie `hc_google`, then redirects to Google
- `googleHandler(req: NextRequest): Promise<Response>`
- `type GoogleResult = "tested" | "connected" | "cancelled" | "not-connected" | "taken" | "has-other" | "unavailable" | "expired" | "bad-client" | "unreachable" | "failed"`

**Rules:**
- The route file sends only `signin/google` and `callback/google` to `googleHandler`. Every other path keeps using the existing handlers.
- Provider checks are `pkce` and `state`.
- The `signIn` callback reads the intent, removes the cookie, then:
  - **no intent, or `sign-in`:** needs `available` and a connected user, otherwise returns a redirect with the reason
  - **`test`:** needs the same admin still signed in with the same `sessionVersion`; records the fingerprint; always returns a redirect
  - **`connect`:** needs the same person still signed in with the same `sessionVersion`, and `available`; connects; always returns a redirect
- The shared `jwt` callback maps a Google sign-in through `userForGoogle` and copies `id` and `sessionVersion`. No match returns null.
- A successful sign-in marks the browser as known, as a password sign-in does.
- The per-request logger notes the failure kind, so a wrong client secret reads as `bad-client` and a network failure as `unreachable`. It never logs tokens or the secret.
- `pages.signIn` and `pages.error` of this instance point to `/api/google/result`, which `proxy.ts` lets through signed in or not. That route only accepts known result names and only redirects to `/login` or `/settings?tab=sign-in`.
- The CSP becomes `form-action 'self' https://accounts.google.com`. Without it, Chrome blocks the redirect after a form post when scripts haven't loaded.

- [ ] **Step 1: Write failing tests** through the real handlers, as in `lib/auth-handlers.test.ts`. Google is a stand-in: `fetch` stubbed for its discovery, token and key addresses, with ID tokens signed by `jose`.
  - a connected account gets a session with the right user, and `mustResetPassword` and `mustSetUpTwoFactor` still apply
  - an unconnected account, one with only a matching email, and one belonging to a deleted user get no session
  - switch off, settings changed since the test, or a direct request to `signin/google`: no session
  - a test and a connection never create or replace a session cookie
  - connect refuses after a password change, a sign-out, or as a different signed-in user
  - expired, altered or reused intents do nothing
  - a callback with a missing or wrong `state` does nothing
  - cancelling gives `cancelled`, a refused client gives `bad-client`, a network failure gives `unreachable`
  - the result route ignores unknown names and never redirects off-site
  - password sign-in, two-factor and ordinary session reads never query Google settings
- [ ] **Step 2:** Move the shared callbacks without changing them; run `npx vitest run lib/auth-handlers.test.ts`. Expected: still PASS.
- [ ] **Step 3:** Implement the rest and run `npx vitest run lib/google lib/auth-handlers.test.ts lib/proxy.test.ts lib/security-headers.test.ts`. Expected: PASS.
- [ ] **Step 4:** Remove each protection in turn (state check, intent owner check, availability check in the callback, unconnected check). Expected: a test fails each time. Restore the files.

### Task 5: Screens and actions

**Files:** Create `lib/actions/google.ts` and its test, `components/settings/sign-in/google-setup.tsx`, `google-connection.tsx`; modify `app/(app)/settings/page.tsx`, `app/login/page.tsx`, `components/settings/user-management.tsx`, `lib/actions/users.ts`, `lib/field-help/settings.ts`.

**Interfaces (Produces):** admin only: `saveGoogleSettings`, `testGoogle`, `switchGoogle(on)`, `disconnectUserGoogle(userId)`. Everyone: `connectMyGoogle(password)`, `disconnectMyGoogle(password)`, both through `confirmPassword`. Public: `signInWithGoogle`.

- [ ] **Step 1: Write failing action tests:** non-admins are refused; connect and disconnect need the password and share its limit; nobody can act on someone else's connection except an admin; all refuse while a forced step is owed.
- [ ] **Step 2: Admin card, "Sign in with Google":** numbered steps for creating the Google client, the redirect address with Copy, client ID, secret (shown only as "Saved"), **Test with Google**, then the switch. While locked, the switch lists each reason from `BLOCK_TEXT`. The steps cover Google's "redirect_uri_mismatch" page, publishing the consent screen so sign-in isn't limited to listed test users, and recommend Google's 2-Step Verification. While backup protection is None, show the same amber note the two-factor card uses.
- [ ] **Step 3: Personal card:** shown when Google is available or the person is connected. Connect (password first), the connected address, Disconnect with "This signs you out everywhere."
- [ ] **Step 4: Sign-in page:** the button below the password form, only when available **and** the page was opened at the public address. Messages for each result. `not-connected` reads: "This Google account isn't connected. Sign in with your password, then connect it in Settings."
- [ ] **Step 5: Users table:** a "Google" badge, and "Disconnect Google" for admins.
- [ ] **Step 6:** Run `npx vitest run lib/actions lib/google lib/field-help` and `npx tsc --noEmit`. Expected: PASS.

### Task 6: Backup and restore

**Files:** Modify `lib/backup/backup.ts`, `raw-settings.ts`, `settings-server.ts`, `restore.ts`, `restore-server.ts`, `lib/install/secret-notices.ts` with its server file, `components/settings/data/restore-panel.tsx`, `scripts/restore.ts`, and tests.

- [ ] **Step 1: Write failing tests:** a protected backup carries the client secret to another `AUTH_SECRET`; an unprotected one leaves it out and reports `re-enter`; backups from before this part still restore; restored onto the same address and settings, Google keeps working, and onto a different address it is unavailable until tested; the readable export contains none of it; an unreadable secret adds "Google sign-in secret" to the amber banner.
- [ ] **Step 2:** Implement and rerun `npx vitest run lib/backup lib/install`. Expected: PASS.

### Task 7: README and full verification

- [ ] **Step 1: README:** a Google section with what it needs (a domain with HTTPS and your own free Google client), setup steps, connecting, turning it off, and the restore notes. Update the settings table and the "Can I reach it from outside" answer.
- [ ] **Step 2:** Lint, `npx tsc --noEmit` and `npx vitest run` together, then `npm run build`. Expected: all pass.
- [ ] **Step 3: Upgrade check first,** as in part 2: a database and sessions from the current commit; no new button or prompt, everyone still signed in.
- [ ] **Step 4: Browser run** on the production build at `http://localhost`, with Google's pages replaced by a stand-in: locked switch and reasons, saving, and leaving for `accounts.google.com` with the right redirect address and scopes, in Chromium, Firefox and WebKit, with and without JavaScript.
- [ ] **Step 5:** Look at the new cards and sign-in page at phone and desktop width, light and dark.
- [ ] **Step 6: Owner's check, which can't be done here:** on the real domain, create the Google client, run the test, turn it on, connect, sign out, and sign in with Google. Say clearly in the report that this is still to do.
- [ ] **Step 7:** One fresh reviewer for the whole part, then fix findings test-first.
