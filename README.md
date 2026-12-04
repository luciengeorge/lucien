# Lucien

Lucien George's personal site and AI portfolio assistant ("Poof").

A TanStack Start full-stack app: a public chat UI grounded in markdown about Lucien, static work/resume/about pages, Better Auth (owner-only), and a Convex backend.

## What it does

- Public chat at `/` - visitors ask about Lucien; Poof answers using only the `content/` corpus
- First assistant message is a cached, LLM-written intro baked into the first paint
- Per-visitor conversation history persisted in Convex
- Static pages: about, skills, education, work (per role), resume (HTML + downloadable PDF)
- SEO + AI-crawler surfaces: rich JSON-LD, `/sitemap.xml`, `/llms.txt`, `/llms-full.txt`
- Owner-only auth (allowlisted email) with email verification

## Stack

- TanStack Start (Vite + Nitro), TanStack Router / Query / Form
- React 19 + React Compiler
- Tailwind CSS v4, shadcn-style UI on Base UI / Radix, `motion`, `sonner`
- Convex + `@convex-dev/better-auth`, `@convex-dev/rate-limiter`, `@convex-dev/react-query`
- Vercel AI SDK (`ai` v6) + OpenAI
- Better Auth (email/password, verification, allowlist gate)
- `@react-pdf/renderer` (resume PDF)
- Sentry, PostHog, Vercel Analytics + Speed Insights
- Vitest (unit/convex/jsdom) + Playwright (e2e) + a Poof eval harness
- oxfmt + oxlint, `tsgo` (TS native preview) for typecheck
- pnpm, Node 24 (`.nvmrc`); pnpm version pinned by `packageManager`

### Models

- Chat, intro generation, weekly digest: `gpt-5.6-luna`

## App structure

```text
src/
  routes/                 Pages + API routes (file-based)
  components/             chat/, ui/, content/, resume/, site-nav, etc.
  integrations/           Convex, PostHog, TanStack Query providers
  lib/                    auth, content registry, resume, sessions, analytics, logger, schemas
  router.tsx start.ts server.ts styles.css
convex/
  schema.ts               conversations + messages + messageParts + intros
  conversations.ts        conversation persistence (queries/mutations)
  intro.ts                cached LLM intro (stored in the intros table)
  http.ts                 Better Auth routes
  betterAuth/             Better Auth Convex component (schema is generated)
content/                  Markdown knowledge base + system-prompt.md + resume.json
evals/                    Poof eval harness (datasets, run.ts, judge.ts)
scripts/refresh-intro.ts   Regenerates the cached intro from the full corpus
tests/e2e/                Playwright specs
```

## Routes

- `/` chat page (edge-cacheable)
- `/about`, `/skills`, `/education`, `/contact`, `/privacy` content pages (rendered from `content/`)
- `/work`, `/work/$slug` work history (entries from `src/lib/content/work-meta.ts`)
- `/writing`, `/writing/$slug` articles (entries from `src/lib/content/writing-meta.ts`)
- `/resume` HTML resume · `/api/resume/pdf` PDF · `/resume.pdf` → 301 to the PDF
- `/login`, `/signup` auth pages
- `/api/chat` streamed chat API (POST only)
- `/api/auth/$` Better Auth handler
- `/sitemap.xml`, `/llms.txt`, `/llms-full.txt` SEO / AI-crawler surfaces
- A `.md` twin of every page (`/about.md`, `/work/$slug.md`, `/resume.md`, …) plus `/index.md`
  and `/agents.md`. Requests that prefer markdown via `Accept` are served the twin, so agents get
  source instead of HTML (`src/lib/markdown-negotiation.ts`, `src/lib/agent-representation.ts`)

## How chat works

1. The frontend posts `{ id, message }` to `/api/chat`.
2. The handler requires the conversation-session cookie's `sessionId`. Ownership is enforced by `getConversationById`, which filters by `sessionId` (404 when not owned); the cookie's `conversationId` only names the newest conversation and is not compared.
3. It loads the conversation from Convex (`getConversationById`).
4. The whole `content/` corpus and today's date fill `content/system-prompt.md` (`{context}`, `{today}`) via `renderSystemPrompt` (`src/lib/chat/system-prompt.ts`), shared with the eval harness.
5. The user message is persisted; `gpt-5.6-luna` streams the answer (with the `download_resume`, `link_work_entry` and `contact_lucien` tools).
6. `onFinish` persists the assistant message.

The homepage's first message is a separate **cached intro** (`convex/intro.ts`) so a new visit renders an LLM intro without a per-request model call. `refreshIntro` generates it from the same full corpus the chat uses, once per prompt version (`INTRO_VERSION`) and content hash, and stores it in the `intros` table. `getCachedIntro` returns the current one (the latest written, or re-promoted when content rolls back), or `null` before the first refresh (callers then use the static `HOMEPAGE_INTRO_FALLBACK`). The `Refresh intro` workflow (`.github/workflows/intro.yml`) runs it after every successful production deploy (GitHub `deployment_status` from Vercel), and on manual dispatch. It has to wait for the deploy: Vercel's build command (`pnpm dlx convex deploy --cmd 'pnpm build'`) is what deploys the Convex functions.

Key files:

- `src/routes/api/chat/index.ts`
- `src/lib/chat/corpus.ts`, `convex/intro.ts`, `scripts/refresh-intro.ts`
- `content/system-prompt.md`

## Local setup

### 1. Install deps

Before running `pnpm install`, set `HUGEICONS_TOKEN` in your environment. Two `@hugeicons-pro/*` deps resolve from a private registry (see `.npmrc`), so `pnpm install` fails without it. Get the token from your hugeicons.com account; CI reads it from the `HUGEICONS_TOKEN` GitHub Actions secret.

```bash
pnpm install
```

### 2. Create `.env.local`

Copy the template, then fill in values:

```bash
cp .env.example .env.local
```

Minimum local env:

```bash
VITE_CONVEX_URL=
VITE_CONVEX_SITE_URL=
BETTER_AUTH_SECRET=
TOAST_SECRET=
OPENAI_API_KEY=
SITE_URL=http://localhost:3000
```

Optional:

```bash
VITE_POSTHOG_KEY=
VITE_POSTHOG_HOST=
VITE_SENTRY_DSN=
RESEND_API_KEY=
RESEND_FROM_EMAIL=
SENTRY_ORG=
SENTRY_PROJECT=
SENTRY_AUTH_TOKEN=
```

Notes:

- `TOAST_SECRET` seals the conversation + toast cookies - the app throws without it
- `RESEND_API_KEY` / `RESEND_FROM_EMAIL` are needed for email verification
- PostHog is optional and safely no-ops if unset
- Sentry build vars only matter for release uploads / source maps
- `AUTH_ALLOWED_EMAILS` and `E2E_TEST_MODE` are dev/e2e-only (never set in prod)

### 3. Start Convex

```bash
pnpm dlx convex dev
```

### 4. Generate the intro (optional)

Builds the corpus from `content/`, hashes it, and runs `intro:refreshIntro` on the dev deployment (from `.env.local`) via `npx convex run`, so you need a logged in Convex CLI session (e.g. from step 3). Until it runs, the homepage uses the static fallback intro.

```bash
pnpm intro:refresh
```

### 5. Run the app

```bash
pnpm dev
```

App runs on `http://localhost:3000`.

## Auth

- Better Auth is configured in `src/lib/auth-config.ts` (shared with the Convex component in `convex/betterAuth/`)
- Email/password is enabled; email verification is required (relaxed only when `E2E_TEST_MODE=true`)
- **Allowlist gate:** a `before` hook rejects sign-in/sign-up unless the email is allowlisted. Only the owner email is allowed in prod (extra emails via `AUTH_ALLOWED_EMAILS` on dev), so auth is effectively single-user despite the public-looking UI
- Auth HTTP handler: `src/routes/api/auth/$.ts`; Convex routes registered in `convex/http.ts`

Route protection:

- logged-in users are redirected away from `/login` and `/signup`
- `/` and `/api/chat` are public (chat is scoped by the conversation cookie, not by login)

## Database / persistence

App schema (`convex/schema.ts`):

- `conversations` - `createdAt`, `updatedAt`, `sessionId?`, `title?`
- `messages` - `conversationId`, `role`, `uiMessageId`, `createdAt`, `modelId?`, `provider?`, `metadataJson?`
- `messageParts` - `messageId`, `order`, `partJson`, `type`, plus tool/text columns

Better Auth tables (`user`, `session`, `account`, `verification`, `jwks`) live in the betterAuth component (`convex/betterAuth/schema.ts`, generated). The `intros` table (`key`, `text`, `promotedAt`; indexes `by_key`, `by_promoted_at`) holds the cached homepage intro.

## Useful commands

```bash
pnpm dev
pnpm build
pnpm start
pnpm test          # vitest (convex + node + jsdom projects)
pnpm test:e2e      # playwright
pnpm evals         # Poof eval harness
pnpm typecheck     # tsgo --noEmit
pnpm lint          # oxfmt + oxlint
pnpm format
pnpm intro:refresh
```

## Conventions

- TypeScript strict mode; `#/*` import alias → `src/*`
- File-based routing in `src/routes`
- Forms use TanStack Form + Zod
- Styling uses Tailwind utilities + shared UI primitives
- Formatting/linting: `oxfmt` + `oxlint`; typecheck via `tsgo`
- Generated files (do not edit): `src/routeTree.gen.ts`, `convex/_generated/`, `convex/betterAuth/schema.ts`

## Observability

- Sentry wired for client (lazy-loaded) and server (`instrument.server.mjs`)
- PostHog provider mounted globally (typed events in `src/lib/analytics.ts`)
- Vercel Analytics + Speed Insights

Relevant files: `src/start.ts`, `src/server.ts`, `src/router.tsx`, `vite.config.ts`, `nitro.config.ts`, `src/integrations/posthog/provider.tsx`.

## Testing

- Vitest (`vitest.config.ts`) runs three projects: `convex` (edge-runtime, `convex-test`), `node` (`src` + `evals` `*.test.ts`), `jsdom` (`*.test.tsx`)
- Playwright e2e in `tests/e2e/` (auth setup project seeds a throwaway user; logged-out + logged-in specs)
- `pnpm evals` runs the Poof eval harness; CI also runs it as a blocking PR check

## Deployment

- Built with Vite + Nitro; deployed to Vercel
- `nitro.config.ts` sets security headers (CSP/HSTS/etc.), edge-caches the homepage, and `no-store`s API routes
- `pnpm build` copies `instrument.server.mjs` into the server output for runtime Sentry (errors only: no tracing, no OTel auto-instrumentation)

## Adding content

To update Lucien's knowledge base:

1. Add or edit markdown files in `content/`
2. Keep `content/system-prompt.md` for prompt instructions only (it's excluded from the corpus)

No manual step: the chat picks up content on the next Vercel deploy, and the intro refreshes via the `Refresh intro` workflow right after it. Bumping `INTRO_VERSION` works the same way, since the Vercel build also deploys Convex.

The same `content/*.md` drives the chat prompt, the cached intro and the rendered HTML pages + `/llms-full.txt`.

## Known limitations

- Auth is owner-only (allowlist), not open signup
- No role/permission system
- Small route surface; Convex is used for chat persistence, the cached intro, and auth (not broader app data)
