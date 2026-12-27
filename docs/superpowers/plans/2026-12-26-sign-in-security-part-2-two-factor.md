# Sign-in Security Part 2 (Two-Factor) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** People can protect their password sign-in with an authenticator app, emailed codes or both, skip the code on remembered computers, and admins can require it, without anyone getting locked out for good.

**Architecture:** Rules live in pure modules under `lib/two-factor/` with injected dependencies, like `lib/auth-credentials.ts`. A correct password for a protected account creates a short-lived ticket instead of a session; a second next-auth credentials provider turns ticket plus code into a session. The require rule extends the forced-step gate built in part 1.

**Tech Stack:** Next.js 16, next-auth 5 beta, Prisma 7 on SQLite/libSQL, Vitest, Node `crypto`, `uqr` 0.1.3 (MIT, no dependencies) for the QR matrix.

**Spec:** `docs/superpowers/specs/2026-12-26-sign-in-security-design.md`, Part 2 and "Backup and restore".

## Global Constraints

- Part 1 must be in the working tree first. **Do not commit.** No AI attribution anywhere. Applies to subagents too.
- Never open or write `prod/` or `prod.db`. Before any Prisma command, confirm `DATABASE_URL` points at a scratch file.
- Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code (`AGENTS.md`).
- **A correct password alone never creates a session for a protected account**, by any route, including a direct post to `/api/auth/callback/credentials`.
- When something is broken (mail down, stored secret unreadable), sign-in fails closed. It never skips the code.
- TOTP: SHA-1, 6 digits, 30 seconds, one step either way, each code usable once.
- Email codes: 6 digits, 10 minutes, one use, at most 5 emails per user per hour.
- Tickets: 10 minutes, 5 wrong tries. Across tickets: 10 wrong tries per user per 15 minutes.
- Recovery codes: 10, one use each, shown once.
- Remember period: 30, 90 (default), forever, or 1 to 400 days. Require rule: nobody (default), admins, everyone.
- **Updating changes nothing by default:** no two-factor, rule at nobody, no one signed out, no new required step.
- Never log or send to the browser: app secrets (except during setup), codes, tokens, hashes.
- If `package-lock.json` changes, regenerate it with `npx npm@10 install --package-lock-only`. npm 11 on Windows drops entries that Linux installs need.
- Failure counts are reserved before the check and taken back on success, as in `verifyLogin`.

## Review Focus

1. Double-clicking Continue, or the same code sent twice at once: exactly one sign-in. (Task 3)
2. Password changed, or account deleted, while the code page is open: the ticket is dead. (Task 3)
3. The phone's clock is a minute or more off: codes fail, and the message suggests checking the clock. (Task 3)
4. Mail is turned off after someone chose email only: they see why, and recovery codes still work. (Task 3)
5. An admin requires two-factor while people are signed in and mail isn't set up: everyone can still set up the app, and nobody loops between pages. (Task 6)

## Files

| File | Responsibility |
|---|---|
| `lib/two-factor/totp.ts` | TOTP and base32 |
| `lib/two-factor/codes.ts` | Recovery codes, email codes, ticket tokens |
| `lib/two-factor/policy.ts` | Remember period and require rules |
| `lib/two-factor/challenge.ts`, `challenge-server.ts` | Deciding if a code is needed; checking it |
| `lib/two-factor/enroll-server.ts` | Turning methods on and off |
| `lib/two-factor/state-server.ts` | Loading a user's methods and the household settings |
| `lib/actions/two-factor.ts` | Server actions for settings and setup |
| `app/login/code/page.tsx`, `app/set-up-two-factor/page.tsx` | The two new pages |
| `components/settings/sign-in/*` | Settings cards |

---

### Task 1: Codes

**Files:** Create `lib/two-factor/totp.ts`, `lib/two-factor/codes.ts` and a test beside each.

**Interfaces (Produces):**
- `newTotpSecret(): string` (20 random bytes, base32), `totpCode(secret: string, step: number): string`, `totpStep(now: Date): number`
- `matchTotp(secret: string, input: string, now: Date, lastStep: number | null): number | null`: the matching step, or null. Steps at or below `lastStep` never match.
- `totpUri(secret: string, email: string): string` with issuer `HomeCenter`
- `newRecoveryCodes(): string[]`, 10 codes of 16 characters shown as `xxxx-xxxx-xxxx-xxxx`, from an alphabet without 0, O, 1, I and L
- `hashRecoveryCode(input: string): string`: SHA-256 after removing spaces and dashes and ignoring case. Not keyed by `AUTH_SECRET`.
- `newEmailCode(): string` (`randomInt`, zero-padded), `hashEmailCode(code: string, context: string): string` (HMAC-SHA-256 with `AUTH_SECRET`)
- `newTicketToken(): string`, `hashTicketToken(token: string): string` (same shape as browser tokens)
- `cleanCode(input: unknown): string`: trims and drops inner spaces

- [ ] **Step 1: Write failing tests.**
  - The SHA-1 vectors from RFC 6238 appendix B, last 6 digits: times 59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000 give `287082`, `081804`, `050471`, `005924`, `279037`, `353130` for the ASCII secret `12345678901234567890`.
  - One step early or late matches, two steps don't, a used step doesn't, `"287 082"` does, and letters, 5 digits and an empty string don't.
  - The URI encodes an email containing `+`.
  - Recovery codes are unique and match the format. `ABCD-…`, lower case and no dashes all hash the same. The hash is unchanged when `AUTH_SECRET` changes.
  - Email codes are always 6 digits, and the hash differs by context.
- [ ] **Step 2:** Run `npx vitest run lib/two-factor`. Expected: FAIL.
- [ ] **Step 3: Implement** with Node `crypto`, comparing with `timingSafeEqual`.
- [ ] **Step 4:** Rerun. Expected: PASS.

### Task 2: Data and rules

**Files:** Modify `prisma/schema.prisma`; create a `two_factor` migration, `lib/two-factor/policy.ts` with its test, and `lib/two-factor/state-server.ts`.

**Interfaces (Produces):**
- `TwoFactor`: `userId @id`, `totpSecretEnc?`, `totpLastStep Int?`, `pendingTotpEnc?`, `emailEnabled Boolean @default(false)`, `updatedAt`
- `RecoveryCode`: `id`, `userId`, `codeHash`, `usedAt?`, `@@unique([userId, codeHash])`
- `SignInTicket`: `id`, `userId`, `tokenHash @unique`, `sessionVersion Int`, `failures Int @default(0)`, `emailCodeHash?`, `emailCodeExpiresAt?`, `expiresAt`, index on `userId`
- `EmailCode`: `id`, `userId`, `purpose` (`ENABLE` | `CHANGE_EMAIL`), `email`, `codeHash`, `failures Int @default(0)`, `expiresAt`, `@@unique([userId, purpose])`
- `SignInSettings`: singleton, `requireTwoFactor` (`NOBODY` | `ADMINS` | `EVERYONE`, default `NOBODY`), `rememberDays Int @default(90)`, where 0 means forever
- `UserBrowser` gains `rememberedAt DateTime?`
- `parseRememberDays(input: unknown): number | null`: an integer from 0 to 400, else null
- `isRemembered(b: { rememberedAt: Date | null; lastUsedAt: Date }, days: number, now: Date): boolean`
- `mustSetUp(rule, role: string, hasMethod: boolean): boolean`
- `loadTwoFactorState(userId): Promise<{ app: "on" | "off" | "unreadable"; email: boolean; recoveryLeft: number }>`
- `loadSignInSettings(): Promise<{ requireTwoFactor; rememberDays: number }>`, with defaults when there is no row

All per-user rows cascade on delete. The SQL only adds tables, indexes and the one nullable column.

- [ ] **Step 1: Write failing policy tests:** 0 days never expires; exactly N days counts and N days plus 1 ms doesn't; null `rememberedAt` never counts; shortening the period applies to existing rows. `parseRememberDays` rejects -1, 401, 1.5, `""` and `"abc"`. `mustSetUp` for all three rules, both roles, with and without a method.
- [ ] **Step 2:** Run (FAIL), implement, run (PASS).
- [ ] **Step 3:** Create the migration against a scratch database and read the SQL.

### Task 3: Signing in with a code

**Files:** Create `lib/two-factor/challenge.ts` with its test, `lib/two-factor/challenge-server.ts`, `app/login/code/page.tsx`; modify `auth.ts`, `app/login/page.tsx`, `proxy.ts`, `lib/field-help/auth.ts`.

**Interfaces:**
- Consumes: Tasks 1 and 2; `verifyLogin`, `createLoginThrottle`, `rememberBrowser` from part 1
- Produces: `afterPassword(user: SignedInUser, deps): Promise<{ status: "signed-in" } | { status: "code"; ticket: string }>`
- Produces: `checkCode(input: { ticket: string | null; method: "app" | "email" | "recovery"; code: unknown }, deps): Promise<CodeResult>`, where `CodeResult = { status: "ok"; user: SignedInUser } | { status: "wrong"; left: number } | { status: "expired" | "paused" | "unavailable" }`
- Produces: `sendSignInCode(ticket, deps): Promise<"sent" | "limited" | "expired" | "unavailable">`
- Cookie `hc_ticket`: httpOnly, `sameSite: "lax"`, path `/`, 10 minutes, `secure` over HTTPS

- [ ] **Step 1: Write failing `afterPassword` tests:** no method gives `signed-in`; a method gives `code`; a remembered browser gives `signed-in`; a browser remembered for another user, or past the period, gives `code`; an unreadable app secret with no other method still gives `code`.
- [ ] **Step 2: Write failing `checkCode` tests:**
  - each method succeeds once, and the ticket is gone afterwards
  - the same app code or recovery code fails on a second ticket
  - two identical calls at once: exactly one `ok`
  - the fifth wrong try ends the ticket, and then even the right code gives `expired`
  - ten wrong tries across tickets give `paused` for that user only
  - an expired ticket, a changed `sessionVersion`, a deleted user or no cookie gives `expired`
  - a method the user hasn't enabled gives `unavailable` and costs no try
  - 20 wrong tries at once compare at most 5 codes
- [ ] **Step 3: Write failing `sendSignInCode` tests:** a new code replaces the old one; the sixth in an hour is `limited`; mail not ready, or a failed send, is `unavailable` and stores no code; only a user with email enabled gets one.
- [ ] **Step 4:** Run `npx vitest run lib/two-factor` (FAIL), implement, run (PASS). In `challenge-server.ts`, claim each code and the ticket with conditional updates or deletes that must affect exactly one row, in one transaction. Creating a ticket also deletes that user's expired tickets and email codes, and any others past their time.
- [ ] **Step 5: Wire `auth.ts`.** The password provider calls `afterPassword` after `verifyLogin`. For `code`, set the ticket cookie and throw a `CredentialsSignin` whose `code` is `two_factor`. Add a second `Credentials` provider with id `two-factor` that calls `checkCode`. Mark the browser as known only once a session is really granted, not after the password alone.
- [ ] **Step 6: Build the pages.** `login` sends `two_factor` to `/login/code`, which is added to `publicPaths` in `proxy.ts`. Same card layout as `/login`: code field (`autoComplete="one-time-code"`, `inputMode="numeric"`), "Remember this computer", Continue, then the other methods the user has. Email codes are sent when the user picks email, or on arrival if email is their only method. Reloading must not send another. Without a valid ticket the page goes to `/login`. Messages:
  - wrong: "That code isn't right. {n} tries left. If you use an authenticator app, check that your phone's clock is set automatically."
  - expired: "That took too long or had too many wrong tries. Sign in again."
  - paused: "Too many wrong codes. Wait 15 minutes, then try again."
  - unavailable for email: "HomeCenter can't send email right now. Use another method or a recovery code, or ask an admin to reset your two-factor."
- [ ] **Step 7:** Run `npx vitest run lib/two-factor lib/auth-credentials.test.ts` and `npx tsc --noEmit`. Expected: PASS and no errors.

### Task 4: Remembered computers

**Files:** Modify `lib/known-browser-server.ts` with its test, `lib/actions/users.ts`, `app/change-password/page.tsx`, `lib/password-reset-server.ts`, `app/(app)/layout.tsx`; create `components/settings/sign-in/remembered-computers.tsx`.

**Interfaces:**
- Produces: `rememberComputer(userId, token): Promise<void>`, `forgetComputers(userId, id?: string): Promise<void>` (clears `rememberedAt`, keeps the row), `listRemembered(userId, currentToken): Promise<{ id; label; lastUsedAt; current: boolean }[]>`, `touchBrowser(userId, token): Promise<void>`

- [ ] **Step 1: Write failing tests** with a mocked Prisma, as in the existing file: rotation keeps `rememberedAt`; `forgetComputers` is always limited to the given user; `touchBrowser` writes only when `lastUsedAt` is over a day old.
- [ ] **Step 2:** Implement and rerun (PASS). The layout calls `touchBrowser` without waiting, so a daily user who never signs out still counts as using the computer.
- [ ] **Step 3: Forget all remembered computers** in the same transaction as each of the four password writes: `/change-password`, `changeOwnPassword`, `resetUserPassword` and the emailed reset. Browsers stay known.
- [ ] **Step 4: Build the list:** label, last used, "This computer", Remove, Remove all.

### Task 5: Turning it on and off

**Files:** Create `lib/two-factor/enroll-server.ts` with its test, `lib/actions/two-factor.ts`, `components/settings/sign-in/two-factor-card.tsx`; modify `lib/settings-sections.ts` with its test if one exists, `app/(app)/settings/page.tsx`, `lib/actions/users.ts`, `components/settings/user-management.tsx`, `package.json`.

**Interfaces (Produces),** all acting on the signed-in user only:
- `startApp(password)` → `{ secret, uri }`; `confirmApp(code)` → `{ recoveryCodes?: string[] }`; `disableApp(password)`
- `startEmail(password)`; `confirmEmail(code)` → `{ recoveryCodes?: string[] }`; `disableEmail(password)`
- `replaceRecoveryCodes(password)` → `{ recoveryCodes: string[] }`
- `confirmPassword(userId, password): Promise<"ok" | "wrong" | "paused">`, 10 wrong tries per 15 minutes
- `confirmEmailChange(code)`

- [ ] **Step 1: Write failing tests:**
  - nothing turns on without the right password and then a right code
  - the pending app secret doesn't affect sign-in, and restarting setup leaves a working app in place until the new one is confirmed
  - recovery codes are returned when the first method is confirmed, and not again for the second
  - turning off the last method deletes recovery codes and forgets remembered computers
  - turning off the last method is refused while the rule covers the user
  - email can't be started when mail isn't ready
- [ ] **Step 2:** Implement and rerun (PASS). Add `uqr`, then follow the lockfile constraint.
- [ ] **Step 3: Email changes.** With email codes on, `updateSelf` saves the name, sends a code to the new address and returns `{ confirmEmail: true }`; the old address stays until `confirmEmailChange`, which checks again that the address is free. If mail isn't ready it refuses and says to turn off email codes first. The Edit Profile dialog gets the code field. Test: the address is unchanged before the code, after a wrong code and after 10 minutes.
- [ ] **Step 4: Settings.** Add section `sign-in`, label "Sign-in", visible to everyone. The card shows each method's state and draws the QR as SVG rectangles from `uqr`'s matrix, without raw HTML, beside the typed key. Recovery codes appear once with Copy and Download, and the dialog needs "I've saved these" ticked to close. Copy:
  - both on: "Your account is only as strong as your email, because either one works. For the strictest setup, use only the app."
  - unreadable app: "Your authenticator setup can't be read, usually because AUTH_SECRET changed. Set it up again."
  - for admins when backup protection is None: "Your backups aren't protected, so they won't carry authenticator setups to a server with a different AUTH_SECRET." with a link to Data & backups
- [ ] **Step 5:** Run `npx vitest run lib/two-factor lib/actions` and `npx tsc --noEmit`. Expected: PASS and no errors.

### Task 6: Requiring it

**Files:** Modify `lib/auth-session.ts` with its test, `auth.ts`, `types/next-auth.d.ts`, `proxy.ts`, `lib/actions/two-factor.ts`; create `app/set-up-two-factor/page.tsx`, `components/settings/sign-in/sign-in-policy.tsx`.

**Interfaces:**
- Consumes: `mustSetUp`, `loadSignInSettings`
- Produces: `session.user.mustSetUpTwoFactor: boolean`, worked out on every session read; `withoutPendingSteps` also returns null when it is true
- Produces: `updateSignInPolicy({ requireTwoFactor, rememberDays })`, admin only

- [ ] **Step 1: Write failing tests:** the gate for each flag and both; `updateSignInPolicy` refuses a non-admin, a bad number, and requiring two-factor when the admin has no working method. Working means a readable app secret, or email enabled with mail ready.
- [ ] **Step 2:** Implement and rerun (PASS). `proxy.ts` handles the password change first, then sends to `/set-up-two-factor`. That page also sends people home when they have nothing to do.
- [ ] **Step 3: Setup actions during the forced step.** Only the actions needed to turn a method on accept a session whose single outstanding step is two-factor setup. Test that they refuse one that still owes a password change, and that turn-off and policy actions refuse both.
- [ ] **Step 4: Build the page** from the Task 5 card, with why it's needed, a Sign out button, and email offered only when mail is ready. After setup it shows recovery codes before continuing.
- [ ] **Step 5: Build the admin card:** the rule, and remember for 30 days, 90 days, forever or your own number. Notes: "Applies to people already signed in as soon as they open another page." and "Browsers forget after 400 days without signing in, even with Forever."

### Task 7: Getting back in

**Files:** Modify `lib/actions/users.ts`, `components/settings/user-management.tsx`, `app/(app)/settings/page.tsx`, `package.json`; create `lib/two-factor/reset.ts` with its test and `scripts/reset-two-factor.ts`.

**Interfaces (Produces):**
- `resetUserTwoFactor(id)`: admin only, not for yourself. Removes methods, recovery codes, tickets and email codes, and forgets remembered computers.
- `resetTwoFactorInFile(dbPath: string, email: string): Promise<"reset" | "nothing-set" | "no-user">`, relative imports only

- [ ] **Step 1: Write failing tests** for `resetTwoFactorInFile` on a real scratch file, using `createMigratedDb` from `lib/backup/test-support.ts`: only that user is cleared, the email ignores case, the password is untouched, and an unknown email changes nothing.
- [ ] **Step 2:** Implement and rerun (PASS). Add the script `two-factor:reset`; its usage line gives the Docker form `docker compose exec --user nextjs homecenter npm run two-factor:reset -- you@example.com`.
- [ ] **Step 3:** In Users, show a "Two-factor" badge and a "Reset 2FA" action with a confirmation naming the person. The page sends only a yes or no per user.

### Task 8: Backup and restore

**Files:** Modify `lib/backup/backup.ts`, `raw-settings.ts`, `settings-server.ts`, `restore.ts`, `restore-server.ts` and their tests, `lib/install/secret-notices.ts` with its server file and test, `components/settings/data/restore-panel.tsx`.

**Interfaces:**
- `Secrets` gains `totpSecrets?: Record<string, string>`, user ID to secret; the carried file gains `totpSecretsEnc?` in the same shape
- The successful dry-run report gains `losesTwoFactor: boolean`: someone uses two-factor now and nobody in the backup does

- [ ] **Step 1: Write failing tests:**
  - a protected backup restored under a different `AUTH_SECRET` leaves the app secret readable, and one made with neither other secrets nor two-factor still has `hasSecrets: false`
  - an unprotected one reports `re-enter`, and recovery codes still match
  - a part 1 or older backup, without the new tables, still stages and restores
  - `losesTwoFactor` in both directions, including a backup without the table
  - restoring removes tickets and email codes
  - the readable export contains none of the new tables or columns
  - an unreadable app secret adds "Authenticator apps" to the amber banner list
- [ ] **Step 2:** Implement and rerun `npx vitest run lib/backup lib/install`. Expected: PASS.
- [ ] **Step 3: Restore screen, amber,** when `losesTwoFactor`: "This backup is from before two-factor was set up. After restoring, everyone signs in with just a password until they set it up again." When secrets need re-entering, mention that authenticator codes stop working and recovery codes still work. Print the same warnings in `scripts/restore.ts`.

### Task 9: README and full verification

**Files:** Modify `README.md`

- [ ] **Step 1: README:** a two-factor section covering setup, recovery codes, remembered computers, the require rule, the reset command and why email is the weaker choice; the new row in the settings table; the restore notes.
- [ ] **Step 2: Checks:** `npx npm@10 ci --dry-run` for Linux, then lint, `npx tsc --noEmit` and `npx vitest run` together, then `npm run build`. Expected: all pass.
- [ ] **Step 3: Try the production build** on a scratch database, with a small local SMTP listener that captures the messages:
  - **upgrade first:** a database from before part 2, with an existing user and a session from the old build, keeps that session, signs in with only a password, and shows no new prompts
  - set up the app from its key, sign out, and sign in with a code
  - a direct post of the right password to `/api/auth/callback/credentials` gives no session cookie
  - remember the computer, sign in again without a code, change the password, and be asked again
  - sign in by email code and by recovery code, each once only
  - require it for everyone: a signed-in standard user is sent to setup, `POST /api/uploads` returns 401 until done, and there is no redirect loop
  - run the reset script against the running app, then sign in with only the password
- [ ] **Step 4: Look at the new screens** (code page, setup page, settings cards, recovery dialog, restore warning, and part 1's two banners) at phone and desktop width, in light and dark. Use the fabricated scratch data only.
- [ ] **Step 5: Docker, if its engine is running:** build the image and run the reset script inside the container. Otherwise report it as not tested.
- [ ] **Step 6:** Report commands, results and changed files. Leave everything uncommitted.
