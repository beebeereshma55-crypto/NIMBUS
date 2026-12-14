# NIMBUS Admin Access & Token Operations

## Roles

The project operator is the person trusted by the event owner to operate NIMBUS. For the Buildathon, this should be the designated event/platform administrator (for example, the developer/operator or an authorised faculty/event coordinator). It is a human responsibility, not a GitHub, AWS, or Cloudflare account.

The operator controls the signing secret and issues short-lived admin tokens to approved hosts. Students do not need admin tokens.

## Two different credentials

- `ADMIN_AUTH_SECRET`: private HMAC-SHA256 signing key. The Worker uses it to verify admin tokens. Never paste it into the browser or Admin Login form.
- Admin access token: signed token containing an admin ID, ADMIN role, issue time and expiry. This is what an authorised operator/host pastes into Admin Login.

The Worker checks the signature and expiry on protected admin API requests. Changing the signing secret invalidates all previously issued tokens signed with the old secret.

## Local development

1. From the repository root, create a strong random secret:
   ```bash
   openssl rand -base64 48
   ```
2. Create `worker/.dev.vars` (this file is gitignored) and add:
   ```dotenv
   ADMIN_AUTH_SECRET=paste-the-generated-random-secret-here
   ```
3. Start the Worker locally from `worker/` using `npx wrangler dev --port 8787`. Wrangler loads `.dev.vars`.
4. In another terminal, generate a 12-hour admin token:
   ```bash
   cd ~/Desktop/NIMBUS/NIMBUS-workspace/worker
   npm run admin:token -- nimbus_operator 12
   ```
   The first argument is the admin ID (3–64 letters, numbers, underscores or hyphens); the second is token lifetime in hours (1–720). Keep the printed token private and paste it into the local Admin Login page.

The generator reads `ADMIN_AUTH_SECRET` from the environment or local `.dev.vars`. It does not call Cloudflare or create a remote secret. The token is printed once to the terminal; the operator should share it with the authorised host through a private channel.

## Production setup (only during an approved deployment)

1. Generate a separate production signing secret using `openssl rand -base64 48`.
2. Store it in an approved password manager/secret vault. Do not reuse the local development secret.
3. From `worker/`, set it as a Cloudflare Worker secret:
   ```bash
   npx wrangler secret put ADMIN_AUTH_SECRET --env production
   ```
   Paste the production secret when Wrangler prompts. This command changes a remote Cloudflare secret, so do it only after deployment approval.
4. To issue a production token, run the generator in an isolated trusted environment with that exact production secret supplied as `ADMIN_AUTH_SECRET`. Cloudflare does not reveal stored secret values later; the operator must retain the secret securely to sign future tokens. Never copy the production secret into a public repo, frontend variable, or browser.
5. Share only the generated, time-limited token with the authorised host.

No production secret has been created or deployed by this documentation change.

## Does the token change?

- The signing secret stays the same until the operator deliberately rotates it.
- Each newly generated token has a new issue time and expiry; it is a different token.
- A token remains valid until its expiry, unless the signing secret is rotated. The current implementation does not have a per-token revocation list.
- The generator defaults to 12 hours if no lifetime is supplied. Choose a lifetime that covers the event, not an unnecessarily long period.
- If a token is exposed, rotate the signing secret. This invalidates every token signed with the previous secret, so issue new tokens to authorised hosts.

## Important implementation note

Admin authentication currently uses a shared signing secret and signed bearer tokens, not individual password accounts. The Worker verifies the token on each protected HTTP request. The browser keeps the token in page memory; refreshing the page or closing the tab requires the host to paste it again. Per-token revocation and separate admin roles are future enhancements if the event needs them.
