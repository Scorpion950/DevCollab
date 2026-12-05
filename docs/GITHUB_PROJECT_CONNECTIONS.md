# GitHub project connections

## One-time platform setup

Use a single platform GitHub App for independent customer accounts. In GitHub App settings:

- Set installation availability to **Any account**, rather than only the App owner.
- Set the Homepage URL to the frontend's public URL.
- Set the **Callback URL** and **Setup URL** to `https://YOUR_FRONTEND/api/workspace/integrations/github/callback`. Register the exact callback URL used by `GITHUB_APP_CALLBACK_URL` on the API. Enable redirect on installation updates. Use a stable URL, not an ephemeral preview hostname.
- Leave **Request user authorization (OAuth) during installation** off: DevCollab explicitly starts the PKCE user authorization flow after the installation callback. Existing installations use **Authorize GitHub account** directly.
- Enable expiring user access tokens. DevCollab retains only the encrypted access token, for at most eight hours; it does not retain refresh tokens. After expiry, users authorize again when selecting repositories. Background project synchronization uses independent short-lived installation tokens.
- Request repository **Metadata: read**, **Contents: read**, and **Pull requests: read** only. No write, administration, email or organization-member permissions are required.
- Enable webhooks and set the webhook secret. Use either `https://YOUR_API/api/integrations/github/webhooks` directly, or `https://YOUR_FRONTEND/api/webhooks/github` through the existing byte-preserving relay.
- Subscribe to **Pull request**, **Pull request review**, and **Repository** events. Installation, installation-repository changes and GitHub App authorization revocation events are also handled.

The API needs the existing `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, and `GITHUB_API_BASE_URL`, plus:

| API variable | Value |
| --- | --- |
| `GITHUB_APP_CLIENT_ID` | Nonempty client ID copied from this GitHub App’s settings |
| `GITHUB_APP_CLIENT_SECRET` | Nonempty client secret issued for the same GitHub App |
| `GITHUB_APP_CALLBACK_URL` | Exact registered frontend URL ending in `/api/workspace/integrations/github/callback`, with no query, fragment, or credentials |
| `GITHUB_TOKEN_ENCRYPTION_KEY` | 32 random bytes represented as 64 hex characters |

Generate the encryption key using a secure random generator. Store it in the hosting service's secret manager, use the same value across API replicas, and back it up separately from the database. Rotating it invalidates existing user grants and requires users to authorize again; project installation-based synchronization remains independent. Never use a `NEXT_PUBLIC_` variable for credentials. Never put a private key or installation token in a project row, browser storage or workspace Git configuration.

For local development, `pnpm.cmd dev` runs Nest from `apps/api` and loads `apps/api/.env`. The local frontend callback is typically `http://localhost:3000/api/workspace/integrations/github/callback`. Set the exact URL on the App and API. Run `pnpm.cmd env:check` to identify missing or invalid settings, then restart the development stack to reload the API configuration. A 503 on either GitHub setup action identifies which API settings need attention.

The frontend uses its existing `AUTH_URL`, `API_BASE_URL` and service assertion configuration. The separately hosted Worker uses its existing App ID/private key and internal service secret. Configure API CORS and public Worker WebSocket origins for the frontend. Local callback URLs may use loopback HTTP; production requires HTTPS. Use a separate development App/database for local and preview environments. No customer needs a separate App or environment edits.

## Website workflow

1. Choose the active organization. Enter project details and save the project before leaving for GitHub. The saved project remains usable if setup is cancelled; retries reuse a creation request ID.
2. Use **Authorize GitHub account** to select the GitHub account that can access the repositories. Use **Install or configure App** when an installation needs repository access. Choose a verified installation, repository, and existing base branch. Google, GitHub, and password sign-in users use the same project connection flow.
3. Review the saved project, repository and branch, confirm the connection, optionally assign team roles, and open the project. The GitHub callback returns to the same saved setup. The user may instead continue without a repository or connect later from Project → Repository.

Only current project managers and organization owners/admins, or roles explicitly granted the existing management capability, can manage connections. All callback and connection requests recheck that permission. A callback installation ID is never proof of access: the API verifies the expected App and intersects user access with installation repository access. Legacy organization-installation links alone cannot list private repositories.

To replace a repository, confirm **Disconnect repository**, then select the replacement. Disconnection cancels active AI runs, stops old workspaces and closes collaboration sessions; it preserves tasks, local files, reviews and historical connection identities. Existing live terminal/collaboration connections recheck access and close when revoked. Old proposals cannot apply to a new connection, even if its repository name or commit SHA matches. The external repository and the shared App installation are never deleted.

## Synchronization and retention

Repository identities use GitHub's stable numeric IDs and a separate immutable connection record per connection lifetime. The selected base branch is independent of the repository's current default branch. Installation tokens are read-only and scoped to the repository for repository operations, cached only in server memory. Raw-body HMAC verification precedes webhook processing. Delivery IDs deduplicate successful events; failed deliveries may be retried. Repository events require both installation and repository IDs. Manual synchronization remains available, with a cooldown and visible failure state.

Expired/revoked user grants cannot select repositories. User tokens are AES-256-GCM encrypted with user-bound authenticated data. The authorization callback uses hashed, expiring, single-use state and S256 PKCE. No sign-in identity is linked by email. Existing project connections continue using installation access until the project disconnects or GitHub revokes installation/repository access.

Apply the additive migration during the release before running the updated API. It adds encrypted user authorization, PKCE/session fields, project creation idempotency and a base branch backfilled from existing defaults. It does not reset or remove existing project connections. Do not run E2E tests against Neon: `scripts/run-e2e.mjs` enforces a loopback PostgreSQL database with a test/e2e name.

## External acceptance checks

These need the administrator's GitHub settings and real consenting GitHub accounts; local mocks cannot prove them:

- Configure the App and deploy the release after approval. Check HTTPS callback/webhook delivery and separate API/Worker connectivity.
- With an email/Google DevCollab login, authorize a personal GitHub account, connect a private repository with a non-`main` branch, and verify PR sync and IDE/AI source context.
- With a second customer login and different GitHub account/organization, connect another private repository. Confirm neither can list or connect the other's repositories.
- Exercise an already-installed App, organization installation approval, denied authorization, expired authorization, and permission removal while away on GitHub. Verify the saved project resumes without duplicates.
- Rename a repository, change visibility, remove repository access, suspend/uninstall the App and redeliver a failed webhook. Confirm status and last successful sync remain accurate.
- Disconnect during an active AI run and collaborative IDE/terminal session, reconnect a different repository, and verify old proposals and workspace tickets cannot operate on the new connection.

Official references: [GitHub App user authorization and PKCE](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), [installation access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app).
