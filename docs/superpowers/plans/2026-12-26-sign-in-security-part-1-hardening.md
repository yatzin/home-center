# Sign-in Security Part 1 (Hardening) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** No HomeCenter install runs unnoticed on a public signing secret or keeps `changeme`, a stranger can't lock a household out, and forced password changes can't be sidestepped.

**Architecture:** Install checks are small pure modules in `lib/install/`, used by the seed, a boot script and an admin banner. Sign-in rules stay in the existing pure `lib/auth-credentials.ts` with injected dependencies. `auth.ts` exports a gated `auth()`, so the 40 existing importers get the forced-step rule without edits.

**Tech Stack:** Next.js 16, next-auth 5 beta, Prisma 7 on SQLite/libSQL, Vitest, tsx.

**Spec:** `docs/superpowers/specs/2026-12-26-sign-in-security-design.md` (Part 1, plus the `AUTH_SECRET` warnings under "Backup and restore").

## Global Constraints

- **Do not commit.** Leave changes in the working tree. This applies to subagents too. No AI attribution anywhere.
- Never open or write `prod/` or `prod.db`. Before any Prisma command, confirm `DATABASE_URL` points at a scratch file.
- Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code (`AGENTS.md`).
- Minimum password length stays 6. The only new password rule: `changeme` is refused.
- `changeme` stays the default password.
- An existing install must keep starting after this update, whatever its secret.
- Limits: 10 failures per email, 30 per address, 10 per known browser, each per 15 minutes.
- Never log or display a secret, a password or a browser token.
- `npm audit fix --force` is forbidden.
- Vitest covers `lib/**/*.test.ts` only. Tests don't touch a real database.

## Review Focus

1. A copied older compose file with `ADMIN_PASSWORD: "changeme"` on a new install: must force a change. (Task 1)
2. An existing install whose secret becomes blank: must still boot, with a clear log line. (Task 2)
3. A forced user posting directly to `/api/uploads`: must be refused. (Task 4)
4. A made-up or stale browser cookie: must get the ordinary limits. (Task 5)
5. Two people sharing one browser: one person's wrong guesses must not block the other. (Task 5)

---

### Task 1: `changeme` always leads to a password change

**Files:**
- Create: `lib/install/default-password.ts`, `lib/install/admin-seed.ts`, `lib/install/admin-seed.test.ts`
- Modify: `prisma/seed.ts`, `lib/password-change.ts`, `lib/password-reset.ts`, `app/reset-password/page.tsx` (`ERRORS`), `lib/auth-credentials.ts`, `auth.ts`, `Dockerfile`, `docker-compose.yml`, `.env.example`
- Test: also `lib/password-change.test.ts`, `lib/password-reset.test.ts`, `lib/auth-credentials.test.ts`

**Interfaces:**
- Produces: `DEFAULT_PASSWORD = "changeme"`, `isDefaultPassword(password: string): boolean` (exact match)
- Produces: `adminSeed(env: Record<string, string | undefined>): { name: string; email: string; password: string; mustResetPassword: boolean }`
- Produces: `PasswordChangeError` and `CompleteResult` gain `"default"`
- Produces: `LoginDeps.requirePasswordChange(userId: string): Promise<void>`

- [ ] **Step 1: Write failing tests**

```ts
// admin-seed.test.ts
it("uses the default and forces a change when nothing is set", () => {
  expect(adminSeed({})).toEqual({ name: "Admin", email: "admin@localhost", password: "changeme", mustResetPassword: true })
})
it("treats blank values as not set", () => {
  expect(adminSeed({ ADMIN_NAME: " ", ADMIN_EMAIL: "", ADMIN_PASSWORD: "" })).toEqual(adminSeed({}))
})
it("forces a change when changeme was set explicitly", () => {
  expect(adminSeed({ ADMIN_PASSWORD: "changeme" }).mustResetPassword).toBe(true)
})
it("keeps a chosen password and tidies the email", () => {
  expect(adminSeed({ ADMIN_EMAIL: " Me@X.com ", ADMIN_PASSWORD: "my own one" }))
    .toMatchObject({ email: "me@x.com", password: "my own one", mustResetPassword: false })
})
```

Add to the existing files:
- password-change: a forced change to `changeme`/`changeme` returns `"default"`.
- password-reset: completing with `changeme` returns `"default"` and does not call `consumeToken`.
- auth-credentials: with a `compare` that accepts `changeme`, the result is `ok` with `user.mustResetPassword === true` and `requirePasswordChange` called once with `"u1"`. It is not called for `"right"`, for a failed `changeme`, or when the flag is already set.

- [ ] **Step 2:** Run `npx vitest run lib/install lib/password-change.test.ts lib/password-reset.test.ts lib/auth-credentials.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement the modules and rules.** Check order for new passwords: short, default, mismatch. Message for `"default"`: "Choose a password other than the default one." (field `next`). `requirePasswordChange` in `auth.ts` sets `mustResetPassword: true` and leaves `sessionVersion` alone.
- [ ] **Step 4: Use `adminSeed(process.env)` in `prisma/seed.ts`** with a relative import. Add `COPY --from=builder /app/lib/install ./lib/install` beside the other `lib` copies in `Dockerfile`; the seed runs there with tsx.
- [ ] **Step 5: Blank the password** in `docker-compose.yml`, with the comment "Leave blank to start with `changeme`; you'll be asked to change it when you first sign in." Match the wording in `.env.example`.
- [ ] **Step 6:** Rerun Step 2's command. Expected: PASS.

### Task 2: Refuse a public or missing secret on new installs

**Files:**
- Create: `lib/install/secret-check.ts`, `lib/install/secret-check.test.ts`, `scripts/check-secret.ts`
- Modify: `docker-entrypoint.sh`, `package.json` (`predev`, `prestart`), `docker-compose.yml`

**Interfaces:**
- Produces: `secretState(secret: string | undefined): "ok" | "missing" | "public"` (trims first)
- Produces: `secretBootDecision(state: SecretState, databaseExists: boolean): { exitCode: 0 | 1; lines: string[] }`
- `PUBLIC_SECRET_SHA256 = "5a7bce3cf249abdd5247c5cf897fd394aa6723fa1a2aec13f5f1b8d9924347a2"`, the hash of the only value ever published in this repo

- [ ] **Step 1: Write failing tests.** The public value may appear in the test file, since it is already public.

```ts
expect(secretState(undefined)).toBe("missing")
expect(secretState("  ")).toBe("missing")
expect(secretState(PUBLIC_VALUE)).toBe("public")
expect(secretState("a-private-secret")).toBe("ok")
expect(secretBootDecision("ok", false)).toEqual({ exitCode: 0, lines: [] })
expect(secretBootDecision("missing", false).exitCode).toBe(1)
expect(secretBootDecision("public", false).exitCode).toBe(1)
expect(secretBootDecision("missing", true).exitCode).toBe(0)
expect(secretBootDecision("public", true).exitCode).toBe(0)
```

Also assert that every non-`ok` decision's lines contain `openssl rand -base64 32` and never the secret.

- [ ] **Step 2:** Run `npx vitest run lib/install`. Expected: FAIL.
- [ ] **Step 3: Implement**, with `scripts/check-secret.ts` using `dotenv/config`, `dbPathFromUrl` from `../lib/backup/paths` and relative imports. The missing-secret line for an existing install says sign-in won't work until it is set.
- [ ] **Step 4: Run it after `restore-apply.ts` and before `prisma migrate deploy`**, which creates the database: in `docker-entrypoint.sh` (through `gosu nextjs npx tsx`), `predev` and `prestart`.
- [ ] **Step 5: Blank `AUTH_SECRET` in `docker-compose.yml`** with the comment "Required. Generate your own: openssl rand -base64 32".
- [ ] **Step 6:** Rerun the tests (PASS). Then run the script four times with `DATABASE_URL` set to an absent and an existing file in the scratch folder, each with a blank and a private secret. Expected exit codes: 1, 0, 0, 0.

### Task 3: Admin warnings about the secret

**Files:**
- Create: `lib/install/secret-notices.ts`, `lib/install/secret-notices.test.ts`, `lib/install/secret-notices-server.ts`, `components/secret-banner.tsx`
- Modify: `lib/secret-box.ts`, `app/(app)/layout.tsx`, `components/settings/data/backup-protection.tsx`

**Interfaces:**
- Consumes: `secretState` from Task 2
- Produces: `type StoredSecrets = { mail, llm, pushUrl, pushToken, paperless, backup }`, each `string | null`
- Produces: `unreadableSecrets(stored: StoredSecrets, decrypt: (v: string) => string | null): string[]`
- Produces: `loadSecretNotices(): Promise<{ publicSecret: boolean; unreadable: string[] }>`

- [ ] **Step 1: Write failing tests.** `unreadableSecrets` returns `[]` when all are null or readable. With all unreadable it returns, in order: `"Mail password"`, `"AI key"`, `"Push address"`, `"Push token"`, `"Paperless token"`, `"Backup password"`. For `secret-box`: a value encrypted under one `AUTH_SECRET` decrypts to null after `process.env.AUTH_SECRET` changes, and decrypts again when it is changed back.
- [ ] **Step 2:** Run `npx vitest run lib/install`. Expected: `unreadableSecrets` FAILS. The secret-box test passes already and guards Step 3.
- [ ] **Step 3: Implement.** Cache the derived key in `secret-box.ts`, keyed by the current secret, because `scryptSync` would otherwise run up to six times per page load.
- [ ] **Step 4: Build `SecretBanner`** (`role="alert"`, not dismissible), rendered in the app layout above the page content, for admins only and loaded only for them. Copy:
  - Public secret, red: "This HomeCenter uses a signing key that was published online. Someone could use it to get into accounts or read saved passwords." Steps: (1) In Settings → Data & backups, turn on protection and make a backup. A backup without protection keeps your records and files but loses saved passwords and keys. (2) Generate a new key with `openssl rand -base64 32`. (3) Set it as `AUTH_SECRET` and restart. (4) Restore the backup straight away, because anything added after it is lost. (5) If you protect backups with a password, set that password again.
  - Unreadable, amber: "Some saved passwords can't be read, usually because AUTH_SECRET changed. Enter these again in Settings:" and the list. When it includes the backup password, add "Password-protected backups fail until you do."
- [ ] **Step 5: Add to the "No protection" option body** in `backup-protection.tsx`: "Doesn't carry saved passwords and keys to a server with a different AUTH_SECRET."
- [ ] **Step 6:** Run `npx vitest run lib/install lib/backup lib/actions/paperless-settings.test.ts lib/paperless`. Expected: PASS.

### Task 4: One gate for forced steps

**Files:**
- Modify: `lib/auth-session.ts`, `lib/auth-session.test.ts`, `auth.ts`, `proxy.ts`, `app/change-password/page.tsx`, `app/api/backup/upload/route.ts`

**Interfaces:**
- Produces: `withoutPendingSteps<S extends { user: { mustResetPassword: boolean } }>(session: S | null): S | null`
- Produces from `auth.ts`: `auth(): Promise<Session | null>`, gated and without arguments, and `authWithPendingSteps`, the original next-auth function. Part 2 adds two-factor setup to the same gate.

- [ ] **Step 1: Write failing tests:** null stays null, a session with `mustResetPassword: true` becomes null, and any other session is returned unchanged.
- [ ] **Step 2:** Run `npx vitest run lib/auth-session.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Only `proxy.ts` and `app/change-password/page.tsx` (page and action) use `authWithPendingSteps`. Remove the duplicate check in the backup upload route.
- [ ] **Step 4:** Run the test and `npx tsc --noEmit`. Expected: PASS and no errors. `grep -rn authWithPendingSteps app lib components proxy.ts auth.ts` lists only those files and the export.

### Task 5: Known browsers can't be locked out by strangers

**Files:**
- Create: `lib/known-browser.ts`, `lib/known-browser.test.ts`, `lib/known-browser-server.ts`, `prisma/migrations/<timestamp>_user_browser/migration.sql`
- Modify: `prisma/schema.prisma`, `lib/login-throttle.ts`, `lib/auth-credentials.ts` and their tests, `auth.ts`, `lib/backup/restore-server.ts` and its test, `lib/field-help/auth.ts` if its wording no longer holds

**Interfaces:**
- Produces model `UserBrowser`: `id`, `userId` (cascade delete), `tokenHash`, `label String?`, `createdAt`, `lastUsedAt`, `@@unique([tokenHash, userId])`, `@@index([userId])`. Part 2 adds the remembered field.
- Produces: `BROWSER_COOKIE = "hc_browser"`, `newBrowserToken(): string` (32 random bytes, base64url), `hashBrowserToken(token: string): string` (SHA-256 hex), `readBrowserToken(cookieHeader: string | null): string | null` (null unless 43 base64url characters)
- Changes: `isBlocked(email, ip, browser?: string)`, `recordFailure(email, ip, browser?: string)`, `recordSuccess(email, browser?: string)`
- Adds: `LoginDeps.knownBrowser(userId: string): Promise<string | null>`, returning the token hash when this browser is known for that user

- [ ] **Step 1: Write failing throttle tests.** With `browser` given:
  - only a counter for that browser and email is read, bumped and cleared, with the `perEmail` limit
  - an email or address blocked by others isn't blocked for a known browser
  - reaching the browser's limit blocks that browser only
  - the same browser with another email has its own count
  - a success doesn't clear the shared email count
- [ ] **Step 2: Write failing `verifyLogin` tests:**
  - after strangers block `a@x.com`, a known browser with the right password gets `ok`, and an unknown one gets `throttled`
  - an unknown email never calls `knownBrowser`
- [ ] **Step 3: Write failing cookie tests:** round trip among other cookies. Missing, short and wrong-character values return null.
- [ ] **Step 4:** Run `npx vitest run lib/login-throttle.test.ts lib/auth-credentials.test.ts lib/known-browser.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 5: Implement the pure parts.** `verifyLogin` now finds the user before checking the limit, and still never compares a password while throttled.
- [ ] **Step 6: Add the model and migration.** Create it against a scratch database. The SQL must only create the new table and its indexes.
- [ ] **Step 7: Implement `known-browser-server.ts`:** `knownBrowser(userId, token): Promise<string | null>` and `markBrowserKnown(userId, oldToken: string | null, userAgent: string | null): Promise<string>`. Marking always issues a new token, moves every row on the old hash to the new one and upserts this user's row in one transaction, so a planted cookie stops working. It also deletes rows unused for 400 days. The label is a short browser and system name, never the raw header.
- [ ] **Step 8: Wire `authorize` in `auth.ts`.** Read the token from `request.headers`. After `ok`, mark the browser and set the cookie with `cookies()`: httpOnly, `sameSite: "lax"`, path `/`, 400 days, `secure` when the request is HTTPS (`x-forwarded-proto`, else the URL). A failure to mark the browser is logged and must not block sign-in.
- [ ] **Step 9: Forget all browsers on restore.** `finalizeRestore` deletes all `UserBrowser` rows where it signs everyone out. Extend `lib/backup/restore-server.test.ts` in its existing style.
- [ ] **Step 10:** Run Step 4's command plus `lib/backup/restore-server.test.ts` and `npx tsc --noEmit`. Expected: PASS and no errors.

### Task 6: Dependencies and build context

**Files:** Modify `package.json`, `package-lock.json`, `.dockerignore`

- [ ] **Step 1:** Save `npm audit --omit=dev --json` to the scratch folder as the before state.
- [ ] **Step 2:** Move `shadcn` to `devDependencies` with npm at its current range (`^4.16.1`). It is needed only at build time, for `@import "shadcn/tailwind.css"` in `app/globals.css`.
- [ ] **Step 3:** Run `npm audit fix`. Review the diff: no major version changes, and no direct dependency removed.
- [ ] **Step 4:** Add `prod` and `prod.db` to `.dockerignore`. `COPY . .` currently sends the local production copy into the build stage.
- [ ] **Step 5:** Run `npm ci`, then `npm audit --omit=dev`. Record what remains, the package that pulls it in and whether the app reaches it. Expect `mysql2` through `prisma`, whose fix needs a major version.

### Task 7: README and full verification

**Files:** Modify `README.md`

- [ ] **Step 1: Update the README:** blank `ADMIN_PASSWORD` in the sample, sign in straight after the first start, a new install won't start without its own `AUTH_SECRET`, the known-browser rule, and under Updating: keep your own `AUTH_SECRET` when copying a newer compose file. In the `AUTH_SECRET` row, add that password-protected backups fail until the backup password is set again.
- [ ] **Step 2: Run the checks:** `npm run lint`, `npx tsc --noEmit` and `npx vitest run` at the same time, then `npm run build`. Expected: all pass. Report any failure that also occurs without these changes separately.
- [ ] **Step 3: Try it on a scratch database and uploads folder** with a private secret, a blank `ADMIN_PASSWORD` and a production start:
  - `changeme` leads to the change page, and `changeme` is refused as the new password
  - while the change is pending, `POST /api/uploads` returns 401
  - after the change, sign-in works and sets `hc_browser`
  - ten wrong passwords without the cookie block that email there, while the browser with the cookie still signs in
  - restarted with the public secret, the app starts and the admin sees the red banner; a non-admin doesn't
- [ ] **Step 4: Docker, if available:** build the image. With no data and a blank secret the container exits with the instructions; with a private secret it seeds and serves `/login`. If Docker isn't available, say this was not tested.
- [ ] **Step 5:** Report the commands, results and changed files. Leave everything uncommitted.
