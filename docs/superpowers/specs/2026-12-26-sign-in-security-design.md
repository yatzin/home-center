# Sign-in security, two-factor and Google sign-in: design

Date: 2026-12-26. Status: approved 2026-12-26; all three parts built; Google still to be tried on a real domain.

## Intent
Make HomeCenter safe to sign in to, whether it runs on a home network or behind a public
domain. It holds household records and optionally health records, and it is self-hosted by
many people with different setups. New sign-in features are therefore configurable in
Settings, off by default, and say plainly why they are unavailable.

## Goals
- No install runs on a publicly known signing secret or keeps the `changeme` password.
- Two-factor by authenticator app, email, or both, chosen per user, with remembered computers.
- Optional Google sign-in for existing accounts, usable only after a real test passes.
- Updating never locks out or surprises an existing household.

## Non-goals
Creating accounts through Google, other sign-in providers, passkeys, SMS, a longer minimum
password (stays at 6), encryption of the database or uploads.

## Anti-goals
- A route to a session that skips the code.
- A setting that can lock out the only admin with no way back.
- A Google button that is visible but doesn't work.

## Approaches considered
1. **Extend the current Auth.js setup. Chosen.** Keeps accounts, passwords, sessions and
   instant sign-out. We write and test the two-factor code ourselves.
2. **Move to Better Auth.** Two-factor, trusted devices and Google are built in, but every
   account, session and login check would have to move, and the Google test would still be custom.
3. **A gateway in front (Authelia, Authentik).** Strong, but a second service for every
   household and not manageable from HomeCenter's settings.

Items marked *(call)* below are the designer's, not decisions the owner made.

## Part 1: Hardening

### Signing secret
- `docker-compose.yml`: `AUTH_SECRET` is blank, with a comment on generating one.
- A new install (no database yet) refuses to start with an empty or publicly known secret,
  and logs how to fix it. The known value is compared by SHA-256 *(call)*.
- An existing install using the public value keeps running. Admins see a red banner with steps:
  make a password-protected backup, replace the secret, restart, restore.
- The value remains in git history. History is not rewritten.

### Default password
- `changeme` stays the default. Whenever it is used, including through `ADMIN_PASSWORD`, the
  admin must change it at first sign-in.
- A blank `ADMIN_PASSWORD`, `ADMIN_NAME` or `ADMIN_EMAIL` counts as not set. The sample
  config and README example leave the password blank.
- A successful password check with `changeme` on any existing account sets `mustResetPassword`.
- `changeme` is refused as a new password everywhere a password is set. No other password
  rule changes.
- README: sign in straight after the first start.

### Forced steps enforced in one place *(call)*
`mustResetPassword` is enforced in `proxy.ts`, which skips some upload routes and allows
`/change-password`. Move the rule into the shared `auth()` helper: a session with an outstanding
forced step counts as no session, except to the proxy and the pages that complete the step.
Two-factor setup uses the same mechanism.

### Lockout
- Every successful sign-in marks the browser as known for that user: a random token in an
  httpOnly, SameSite=Lax cookie (Secure over HTTPS), stored only as a hash.
- A known browser gets its own failure count (10 per 15 minutes) and is not blocked by the
  shared per-email or per-address counts. All other browsers keep today's limits.
- Being known never skips the code.

### Dependencies
- Apply compatible `npm audit` updates. Never `--force`.
- Move `shadcn` to dev dependencies. Its stylesheet is imported by `app/globals.css` at build
  time, so confirm the Docker build and a production start still work.
- Report anything left, with the reason.

## Part 2: Two-factor

### Sign-in flow
1. Email and password are checked as today.
2. If the user has no method, or this browser is remembered, they are signed in.
3. Otherwise no session is created. The browser gets a 10-minute, single-use ticket tied to
   that user and their current `sessionVersion`, and goes to the code page.
4. A valid code consumes the ticket and creates the session.

The check lives inside the credentials provider's `authorize`, because
`/api/auth/callback/credentials` can be called directly. A password alone must never produce a
session for a user who needs a code.

### Methods
- **Authenticator app:** standard TOTP (SHA-1, 6 digits, 30 seconds, one step either way). A
  used code can't be used again. The secret is encrypted with `lib/secret-box.ts`. The QR code
  is generated locally and a typed key is offered.
- **Email:** 6 digits, 10 minutes, one use. A new code replaces the last one. Offered only when
  the mail server is set up and its password is readable.
- Users can enable either or both. With both, the app is asked for first and "Email me a code
  instead" is offered. Settings says the account is then only as strong as email.
- A method becomes active only after a correct code. Enabling, disabling, or making new recovery
  codes needs the current password *(call)*.
- With email enabled, a new account email takes effect only after a code sent to it is
  confirmed *(call)*.
- **Recovery codes:** 10, one use each, shown once, stored hashed without `AUTH_SECRET` so they
  survive a changed secret.

### Limits
Five wrong tries end a ticket. Across tickets, 10 wrong tries per user in 15 minutes pause code
entry *(call)*. At most 5 code emails per user per hour *(call)*.

### Remembered computers
- "Remember this computer" on the code page skips the code, not the password, on that browser.
- Admin setting: 30 days, 90 days (default), forever, or a custom 1 to 400 days *(range is a
  call; browsers delete cookies after 400 days at most, so a higher number couldn't be kept)*.
  "Forever" has no limit of its own, but the same browser rule applies: after 400 days without
  signing in on that computer, the code is asked for once. Counted from last use. Changes apply
  at once to computers already remembered.
- Each user sees a list (browser, system, last used) with Remove.
- Changing or resetting the password, or resetting two-factor, forgets all of them.

### Who must use it
- Admin setting: nobody (default), admins, or everyone.
- The admin needs a working method of their own before choosing admins or everyone.
- Anyone covered without a method goes to the setup page and can use nothing else until done.
  This applies on their next page load, including people already signed in, because sessions renew
  and could otherwise avoid the rule indefinitely.
- A covered user can't remove their last method.
- Google users are covered too, because their password still works.

### Getting back in
- Recovery code, or an admin resets that user's two-factor under user management.
- For a locked-out sole admin: a script run in the container that clears one user's two-factor
  by email address. It must work in the production image.
- If a stored app secret can't be read, or mail is down, sign-in never skips the code. It says
  what is wrong and offers the remaining methods and recovery codes.

## Part 3: Google sign-in

### Requirements outside the app
Each install needs its own free OAuth client in Google Cloud, because Google only returns to
addresses registered on that client. Only `openid email profile` is requested. Google requires
HTTPS and a real domain. The server needs outbound access to Google. The setup steps are shown
in Settings and the README, and recommend Google's 2-Step Verification.

### Settings (admin, Settings → Sign-in)
Shows a checklist, the redirect address with Copy, the client ID, the secret (stored encrypted,
never sent back to the browser), Test with Google, and the switch, off by default.

The public address is the existing one under Mail server. The switch is locked, with the reason
shown, when:
- there is no public address, or it is an IP, plain HTTP, a single-word host or a local-only
  name (`.local`, `.lan`, `.internal`, `.home.arpa`). `http://localhost` is allowed for
  development *(call)*;
- `AUTH_URL` is set and differs from the public address, since Auth.js would then use another
  redirect address;
- the page was opened from a different address;
- the client ID or secret is missing, or the secret can't be decrypted;
- the current settings have not passed the test.

### Test
- A real round trip through Google using the production callback address. It never signs anyone
  in or connects an account.
- It is started by an admin and bound to that admin's session by a short-lived signed cookie.
- A pass stores a fingerprint of the address, client ID and secret. Google sign-in is available
  only while the switch is on **and** the fingerprint matches, so any change, or a restore onto
  another address, turns it off until retested.
- A pass unlocks the switch but does not turn it on. Failures are explained in plain words where
  Google reports a cause. An error Google shows on its own page never returns to the app, so the
  setup steps cover the common one, a mismatched redirect address.

### Connecting and signing in
- A signed-in user enters their password and clicks Connect Google in their own settings. The
  link uses Google's permanent account ID, never the email. One Google account per user, and one
  user per Google account.
- The sign-in page shows "Sign in with Google" below the password form only when Google is
  available. Password sign-in always stays.
- An unconnected Google account gets: "This Google account isn't connected. Sign in with your
  password, then connect it in Settings." No account is created.
- Google sign-in skips the code but not a forced password change or two-factor setup.
- Users can disconnect Google, and an admin can disconnect it for them. Disconnecting signs that
  user out everywhere *(call)*.

### Technical constraints found
- `next-auth` accepts a function as its config, so the provider can be read from the database
  without a restart. The function runs on every session read, so load Google settings only for
  Google routes and the sign-in action.
- The test and connect flows can share Auth.js's callback: the `signIn` callback reads the
  signed intent and returns a redirect instead of allowing a session.
- For Google, `user.id` is not a HomeCenter ID. The `jwt` callback must map the Google account
  ID to the user and copy their `sessionVersion`.
- The CSP has `form-action 'self'`, which can block a form post that redirects to Google. Verify
  this in Chrome, Safari and Firefox, including before the page's scripts load.

## Data
New tables: sign-in settings (singleton), two-factor methods per user, recovery codes, sign-in
tickets, browsers per user (known, and optionally remembered), and Google connections. All
per-user rows are deleted with the user. Expired tickets and browsers are cleaned up. Existing
rows are untouched by the migration.

## Backup and restore
- Protected backups also carry the Google secret and authenticator secrets, re-encrypted under
  the new server's `AUTH_SECRET`. Older backups still restore.
- An unprotected backup restored under a different secret leaves authenticator codes unusable.
  Recovery codes, email or the reset script still work. The restore screen says so.
- Restoring forgets known and remembered browsers and open tickets, as it already ends sessions.
- The readable export contains none of this data.
- **Updating the app must never make an existing backup unrestorable.** Changing `AUTH_SECRET` can
  make stored secrets unreadable, so admins are warned prominently, not only in the docs:
  - In the public-secret banner, before the replacement steps: make a protected backup first, and
    what an unprotected one loses (saved passwords and keys, authenticator setups; not records or files).
  - Where two-factor or Google is set up by an admin, and in the backup settings, whenever backup
    protection is None: these backups don't carry the new secrets to a different `AUTH_SECRET`.
  - After a changed `AUTH_SECRET` is detected (stored secrets no longer decrypt): a banner listing
    what must be entered again. This includes the backup password, because password-protected
    backups fail until it is set again.
  - On the restore screen, for a backup made before two-factor existed: restoring it returns
    accounts to password-only sign-in.

## Testing
- Unit tests for each rule, in the style of `lib/auth-credentials.test.ts`: TOTP against the RFC
  6238 vectors, reuse, expiry, limits, remembered periods, the require rule, address checks,
  fingerprint changes and account matching.
- A direct post to the credentials callback with only a password creates no session for a
  two-factor user.
- Backup round trips, with the same and a different `AUTH_SECRET`.
- Upgrade test on a fabricated database, never `prod/`.
- Google's round trip needs a real client, so the owner runs it on their domain. Everything
  around it is tested with a stand-in provider.

## Left to the builder
Table and file names, layout within the existing settings style, wording and field help, the QR
library, and task order within each part. Each part ships on its own and updates the README.
Read the relevant guide in `node_modules/next/dist/docs/` first (see `AGENTS.md`).
