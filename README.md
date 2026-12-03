# DevCollab

**Build together. Ship smarter.**

DevCollab is a collaborative software engineering workspace where human developers and AI coding agents plan, build, review, and ship software together inside organization-scoped environments.

---

## Key Features

- **Authentication & Sessions:** Email/password registration and sign-in (`@node-rs/argon2` Argon2id hashing + DB-backed failed-login rate limiting), optional Google and GitHub OAuth via Auth.js v5, encrypted JWT sessions backed by server-side session revocation records on logout, and short-lived HS256 assertions between Web, API, and Worker.
- **Organizations & Fine-Grained RBAC:** Multi-organization workspaces with organization switching and **Create Organization** available to any authenticated user without disturbing existing memberships; **Owner / Admin / Member** hierarchy with a read-only **Team Directory** on `/app/members` for members; last-Owner protection and ownership transfer; SHA-256 hashed single-use invitations; `permissionsVersion`-synchronized role updates; inline project role editing and capability inspection; and **13 predefined project roles plus Custom Project Roles** separating role names from explicit project capabilities.
- **Project Management, Kanban & Shared Tasks:** Project key task identifiers (`KEY-001`), full-width responsive project **Tasks** workspace switching client-side between 5-column **Board View** and **List View** without reloading, cross-project **Shared Tasks** (`/app/tasks`) supporting shared organization/project visibility alongside a **My Tasks** filter, strict per-task detail access controls with optional project-level unassigned task self-claiming (`allowSelfAssignUnassigned`), compact task detail drawer with scroll lock and overflow actions menu, task comments with edit/moderation controls, task archiving/restore, and full activity history.
- **GitHub Integration & Internal Code Review:** Dynamic per-project GitHub App connection with single-use PKCE user authorization, AES-256-GCM expiring user token encryption, authorized repository search across installations, selectable & switchable project base branch, repository sync with cooldown, pull request filtering/search, unified and side-by-side diff viewer, commit-SHA-aware internal review decisions and line threads (never pushed to GitHub), task-to-PR links, and HMAC-SHA256 webhook verification with delivery deduplication.
- **AI Coding Agents & Human Approval Gates:** Auditable guided workflow (`QUEUED -> PLANNING -> AWAITING_APPROVAL -> RUNNING -> AWAITING_REVIEW -> COMPLETED`), structured line-level edit synthesis and canonical unified diff validation, `.gitignore` and secret-excluding context selection, stale-context plan approval checks, revision history, and per-stage token telemetry.
- **Browser IDE, Local Git & Isolated Terminal:** Fast **Open IDE** navigation (`PendingLink` transition feedback, route loading shell, cached worker runtime capability probing, and dynamic lazy-loading for Yjs collaboration, diff viewer, and AI Assistant panes), multi-tab Monaco Editor backed by persistent `DevWorkspace` lifecycles with responsive resize/pane switching, optimistic conflict checks, File Explorer CRUD & search inside strict symlink/path boundaries, local Git stage/unstage/commit/branch controls, snapshot checkpoints, and xterm.js terminal strictly gated on hardened Docker availability (`SANDBOX_ENABLED=false` / `WORKSPACE_TERMINAL_ENABLED=false` when Docker is absent).
- **Real-Time Collaboration & Repository-Aware AI Assistant:** Private Yjs CRDT collaborative coding sessions (`y-monaco` + Worker `/collab` WebSocket gateway with durable `.bin` snapshots, `OWNER` / `EDITOR` / read-only `VIEWER` roles, live awareness cursors, and instant revocation), plus streaming SSE IDE AI Assistant (`OpenAI`, `Anthropic`, `OpenAI-compatible`, or `NVIDIA NIM`) with Markdown code rendering, cancellation, clickable citations, and conflict-checked patch proposals.
- **Engineering Analytics, Pricing & Budgets:** Role-scoped views across **Organization Analytics** (`/app/analytics`, `OWNER`/`ADMIN`), **Project Analytics** (`/app/projects/[projectId]/analytics`), and **Personal Insights** (`/app/tasks?view=insights`), with versioned `AiModelPricing`, advisory weekly/monthly budgets, honest unknown/unpriced states, timezone-aware date filtering, and formula-safe RFC-4180 CSV exports.

---

## Tech Stack & Monorepo Layout

- **Frontend:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS, Auth.js v5
- **Backend & Worker:** NestJS 11 API (`apps/api`), standalone Node.js Worker + WebSocket server (`apps/worker`)
- **Database:** Neon PostgreSQL with Prisma 7 (`@prisma/adapter-pg`)
- **Tooling:** pnpm `10.32.1` monorepo on Node.js `24+`

| Path | Responsibility |
| --- | --- |
| `apps/web` | Next.js App Router UI, Auth.js session handling, BFF API routes, and marketing site |
| `apps/api` | NestJS REST API, RBAC guards, GitHub App/webhooks, AI/IDE orchestration, and analytics |
| `apps/worker` | AI agent queue processor, local workspace filesystem/Git runtime, Docker terminal, and Yjs `/collab` gateway |
| `packages/ai-core` | AI provider client, context/secret filtering, tar extraction, and unified diff validator |
| `packages/database` | Prisma schema, PostgreSQL adapter, Neon config, and additive migrations |
| `packages/shared` | Shared TypeScript DTO contracts across Web, API, and Worker |
| `docs/` | [Manual Testing Guide](docs/MANUAL_TESTING_GUIDE.md) and [Deployment Checklist](docs/DEPLOYMENT_CHECKLIST.md) |

---

## Prerequisites & Installation

Requires **Node.js `24+`** and **pnpm `10.32+`** (via Corepack or standalone pnpm), plus a Neon PostgreSQL database. Docker is optional and required only for sandboxed test runs and the isolated IDE terminal.

```sh
corepack enable
pnpm install --frozen-lockfile
```

---

## Environment Configuration

Each runtime package loads its own `.env` / `.env.local` file; [`.env.example`](.env.example) documents the complete variable map:

| Package | Template | Target File | Purpose |
| --- | --- | --- | --- |
| Database | [`packages/database/.env.example`](packages/database/.env.example) | `packages/database/.env` | Neon `DIRECT_URL` (migrations) & pooled `DATABASE_URL` (`sslmode=verify-full`) |
| Web | [`apps/web/.env.example`](apps/web/.env.example) | `apps/web/.env.local` | `DATABASE_URL`, `AUTH_URL`, `AUTH_TRUST_HOST`, `AUTH_SECRET`, `INTERNAL_AUTH_SECRET`, `API_BASE_URL`, OAuth |
| API | [`apps/api/.env.example`](apps/api/.env.example) | `apps/api/.env` | `PORT=4000`, `DATABASE_URL`, `INTERNAL_AUTH_SECRET`, `CORS_ORIGINS`, Worker URLs, GitHub App, AI provider |
| Worker | [`apps/worker/.env.example`](apps/worker/.env.example) | `apps/worker/.env` | `WORKER_PORT=4100`, `DATABASE_URL`, `INTERNAL_AUTH_SECRET`, workspace dirs, Docker isolation flags, GitHub/AI |

Generate distinct 32+ byte secrets (`AUTH_SECRET`, and a shared matching `INTERNAL_AUTH_SECRET` across Web, API, and Worker):

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Validate configuration cleanly without exposing secret values:

```sh
pnpm env:check
```

---

## Database Setup & Migrations

```sh
pnpm db:validate
pnpm db:check
pnpm db:deploy
```

Use `pnpm db:migrate` only when authoring new schema migrations during development.

---

## Local Development & Worker Execution

Start the Next.js Web app (`:3000`), NestJS API (`:4000`), and background Worker (`:4100` HTTP + `/terminal` + `/collab` WebSockets) together from a single command via [`scripts/dev.mjs`](scripts/dev.mjs) (after building shared workspace packages once and checking for port conflicts):

```sh
pnpm dev
```

*(On Windows PowerShell/CMD, use `pnpm.cmd dev`. Individual apps can still be launched separately with `pnpm dev:web`, `pnpm dev:api`, and `pnpm dev:worker` when needed; keep optional override variables commented out in `apps/worker/.env` so shared `apps/api/.env` AI/GitHub settings are inherited cleanly.)*

For production verification locally:

```sh
pnpm build
pnpm start
pnpm start:worker
```

---

## GitHub App, AI Provider & OAuth Notes

- **OAuth Login (optional):** Configure `AUTH_GOOGLE_*` and/or `AUTH_GITHUB_*` in `apps/web/.env.local` with callback URLs `http://localhost:3000/api/auth/callback/{google|github}` (or your production domain).
- **GitHub App Integration (optional):** Create one platform GitHub App with **Read-only** permissions for **Contents**, **Metadata**, and **Pull requests**, availability set to **Any account**, **Expire user authorization tokens** checked, and **Request user authorization during installation** unchecked. Set both **Callback URL** and **Setup URL** to `https://<web-origin>/api/workspace/integrations/github/callback` and subscribe to **Pull request**, **Pull request review**, **Repository**, **Installation**, and **Installation repositories** webhooks pointing to `/api/webhooks/github`. Put `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_CALLBACK_URL`, and `GITHUB_TOKEN_ENCRYPTION_KEY` into `apps/api/.env` (plus App ID & Private Key in `apps/worker/.env`).
- **AI Provider (optional):** Set `AI_PROVIDER` (`openai`, `anthropic`, `openai-compatible`, or `nvidia` for NVIDIA NIM OpenAI-compatible endpoints like `https://integrate.api.nvidia.com/v1`), `AI_MODEL`, and `AI_API_KEY` (plus optional `AI_API_BASE_URL` / `AI_PRICE_*`) in `apps/api/.env` (and inherited or mirrored in `apps/worker/.env`).

---

## Organization Lifecycle

Organization Owners can mark an organization as completed to preserve its records in read-only mode, reopen it later, or schedule permanent deletion. Scheduling deletion requires the Owner to confirm the organization name and starts a 48-hour recovery window. The Owner can cancel deletion during that window; every other member loses access immediately. After the window expires, a retryable cleanup process permanently removes only that organization and its organization-owned data. The creator retains a minimal private completion/deletion history, and DevCollab never deletes external GitHub repositories.

Before deletion, Owners can download a practical JSON export containing organization metadata, project summaries, task summaries, comments, member names/roles, and invitation metadata. Exports exclude authentication credentials and private account fields.

## Security Model Summary

- **Sessions & BFF Boundary:** Auth.js JWT sessions verify server-side revocation rows in PostgreSQL on each request; Next.js BFF routes mint 30–45s HS256 user assertions (`devcollab-web` -> `devcollab-api`) so browsers never talk directly to internal APIs with raw identity headers.
- **Authorization & Tenant Isolation:** Every API endpoint enforces `InternalIdentityGuard`, `OrgAccessGuard`, and `ProjectAccessGuard` against active memberships and project role assignments; write/export routes apply per-user rate limiting; unexpected errors pass through `SafeExceptionFilter` without leaking stack traces or DB URLs.
- **Secrets & Workspace Isolation:** Explorer, Context Builder, and AI Assistant exclude `.env*`, keys/PEMs, credentials, `.gitignore` rules, and symlink escapes, and scrub detected tokens before storage or prompt construction.
- **No Unisolated Host Shell Execution:** Sandbox checks (`SANDBOX_ENABLED`) and IDE terminals (`WORKSPACE_TERMINAL_ENABLED`) run exclusively inside hardened Docker containers (`--network=none`, `--read-only`, `--cap-drop=ALL`). When Docker is unavailable, services refuse host shell fallback cleanly.

---

## Testing & Verification

```sh
pnpm env:check
pnpm db:validate
pnpm db:check
pnpm lint
pnpm typecheck
pnpm --filter @devcollab/worker test
pnpm --filter @devcollab/api test
pnpm build
```

After building, set `E2E_DATABASE_URL` to a disposable PostgreSQL database on the local machine (for example `devcollab_e2e`) and apply the repository migrations to it. The runner rejects remote database hosts, including Neon, and passes this explicit URL as both `DATABASE_URL` and `DIRECT_URL`; there is no fallback to configured development or production credentials. The E2E Worker consumes queued jobs, so reserve this database for tests only. Test cleanup deletes only records created by the E2E suites. The navigation suite uses Chromium or Edge and accepts an executable path through `E2E_BROWSER_PATH`.

```sh
node scripts/run-e2e.mjs prod brick7
node scripts/run-e2e.mjs dev navigation
node scripts/run-e2e.mjs
```

Production suites use web/API/Worker ports `3011/4011/4111`. Development suites use `3012/4012/4112`. Pass one or more suite names to rerun just those files.

For end-to-end QA flows in the browser, see [`docs/MANUAL_TESTING_GUIDE.md`](docs/MANUAL_TESTING_GUIDE.md).

---

## Production Deployment

- **Frontend (`apps/web`):** Deploy to Vercel with Root Directory `apps/web` (preconfigured via [`apps/web/vercel.json`](apps/web/vercel.json)) and `AUTH_TRUST_HOST=true`.
- **API (`apps/api`):** Deploy to a persistent Node/Docker host (supports `/api/health`, `/api/health/ready`, SSE streams, and webhook raw-body HMAC checks).
- **Worker (`apps/worker`):** Deploy on Docker-capable compute with persistent block storage mounted for `WORKSPACE_ROOT_DIR` and `WORKSPACE_SNAPSHOT_DIR` plus TLS WebSocket upgrades for `/collab` and `/terminal`.
- **Database (`packages/database`):** Managed Neon PostgreSQL (`DATABASE_URL` pooled runtime + `DIRECT_URL` migrations).

Follow the complete production walkthrough in [`docs/DEPLOYMENT_CHECKLIST.md`](docs/DEPLOYMENT_CHECKLIST.md).

## Project GitHub connections

A platform administrator configures one GitHub App. Users authorize GitHub separately from their DevCollab login, then select an installation, repository and existing base branch entirely through the website. Each project has one optional primary repository; tasks work without one. Project setup saves before an external redirect, resumes the same project on return, and uses an idempotency key to prevent duplicate submissions. The final review confirms the repository connection and offers existing team assignments.

Connections and historical repository identities live in PostgreSQL. AI runs and IDE workspaces use the selected base branch and a verified commit; replacing a connection requires confirmed disconnection first. Existing connection records remain intact after the additive migration. New selections require fresh GitHub user authorization even for previously linked installations.

See [GitHub App setup and verification](docs/GITHUB_PROJECT_CONNECTIONS.md) for the one-time administrator settings, deployment URLs, security boundaries and manual acceptance checks. `DEVCOLLAB_SOURCE_REPOSITORY_URL` controls only the optional public marketing footer link (renamed from `GITHUB_REPOSITORY_URL`). No global repository variable selects a project repository. Existing real environment files are intentionally unchanged.
