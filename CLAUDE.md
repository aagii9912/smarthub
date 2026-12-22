# CLAUDE.md — Syncly Project Intelligence

> This file is the **single source of truth** for any AI code agent working on the Syncly codebase.
> Read this FIRST before making any change. Keep it updated when the project evolves.

---

## 🎯 Project Overview

**Syncly** is an AI-powered Social Commerce platform that manages Facebook Messenger & Instagram DM conversations with an AI sales agent, backed by a full admin dashboard.

- **Live URL:** https://www.syncly.mn
- **Repo:** https://github.com/aagii9912/smarthub.git
- **Language:** Монгол (UI text, comments, docs are in Mongolian)

---

## 🛠️ Tech Stack

| Layer | Technology | Version |
|-------|-----------|---------|
| Framework | Next.js (App Router) | 16.1.1 |
| UI | React | 19.2.3 |
| Language | TypeScript | 5.x |
| Styling | Tailwind CSS | 4.x |
| Database | Supabase (PostgreSQL + RLS) | — |
| Auth | Supabase Auth (Email, Google, Facebook OAuth) | 0.8.0 |
| AI | Anthropic SDK (`@anthropic-ai/sdk`) — Claude Haiku 5.5 via Messages API | 1.3 |
| Validation | Zod | 4.x |
| DB Client | `@supabase/supabase-js` + `postgres` (raw) | 2.89 / 3.4 |
| Monitoring | Sentry (client + server + edge) | 10.34.0 |
| Email | Resend | 6.7.0 |
| Push | Web Push (VAPID) | 3.6.7 |
| Testing | Vitest (unit) + Playwright (E2E) | 4.x / 1.58.x |
| Deployment | Vercel (sin1 region) | — |

---

## 🚀 Commands

```bash
# Development (runs on port 4001)
npm run dev

# Build
npm run build

# Lint
npm run lint

# Type check
npm run typecheck

# Unit tests
npm run test

# E2E tests
npm run test:agent
```

---

## 📁 Source Structure (ACTIVE — use these)

```
src/
├── app/                          # Next.js App Router
│   ├── api/                      # 26 API route groups
│   │   ├── webhook/              # Facebook/IG webhook handler
│   │   ├── chat/                 # AI chat endpoint
│   │   ├── dashboard/            # Dashboard data APIs (stats, products, orders, customers, reports, export)
│   │   ├── admin/                # Super admin APIs
│   │   ├── orders/               # Order management
│   │   ├── cart/                 # Shopping cart
│   │   ├── facebook/             # FB page connection
│   │   ├── payment/              # QPay payment
│   │   ├── subscription/         # Plan management
│   │   ├── ai-settings/          # AI config save
│   │   ├── push/                 # Push notification subscribe/send
│   │   ├── cron/                 # Scheduled jobs (process-messages, daily @ midnight)
│   │   ├── health/               # Health check
│   │   ├── feedback/             # User feedback
│   │   ├── invoice/              # Invoice APIs
│   │   ├── shop/                 # Shop CRUD
│   │   ├── setup-shop/           # Shop onboarding
│   │   ├── user/                 # User APIs
│   │   ├── features/             # Feature flags
│   │   ├── leads/                # Lead management
│   │   ├── meta/                 # Meta data deletion callback
│   │   ├── auth/                 # Auth callback APIs
│   │   ├── docs/                 # API docs page
│   │   ├── debug/                # Debug endpoints (dev only)
│   │   └── debug-auth/           # Auth debug (dev only)
│   │
│   ├── dashboard/                # Dashboard pages
│   │   ├── page.tsx              # Main dashboard (stats overview)
│   │   ├── layout.tsx            # Dashboard layout (sidebar, header)
│   │   ├── products/             # Product management
│   │   ├── orders/               # Order management
│   │   ├── customers/            # CRM / customer list
│   │   ├── inbox/                # Chat inbox (all conversations)
│   │   ├── ai-settings/          # AI configuration
│   │   ├── comment-automation/   # FB/IG comment automation
│   │   ├── flows/                # Button-message flows (canvas editor) — lead shops
│   │   ├── complaints/           # Complaint management
│   │   ├── reports/              # Sales reports
│   │   ├── settings/             # Shop settings
│   │   └── subscription/         # Subscription/plan management
│   │
│   ├── admin/                    # Super admin panel
│   ├── auth/                     # Login, Register, OAuth callback pages
│   ├── setup/                    # Shop setup wizard
│   ├── page.tsx                  # Landing page (marketing)
│   ├── layout.tsx                # Root layout
│   └── globals.css               # Global styles + Tailwind
│
├── lib/                          # Core business logic (MAIN CODE AREA)
│   ├── ai/                       # AI module — Router, Providers, Tools, Handlers
│   ├── facebook/                 # Meta Graph API helpers (messenger.ts)
│   ├── webhook/                  # WebhookService + RetryService
│   ├── services/                 # Business services — CartService, OrderService, ProductService
│   ├── industry-packs/           # One file per business_type (archetype, setup fields, prompt section)
│   ├── leads/                    # Listing-shop lead data: inquiry topics/log, lead_profile, insights report
│   ├── flows/                    # Button-message flows: types, engine (pure), runtime (server)
│   ├── auth/                     # Auth helpers
│   ├── payment/                  # Payment processing
│   ├── invoice/                  # Invoice generation
│   ├── email/                    # Resend email helpers
│   ├── monitoring/               # Sentry helpers
│   ├── validations/              # Zod schemas
│   ├── utils/                    # Rate limiter, general helpers
│   ├── constants/                # App constants
│   ├── landing/                  # Landing page utils
│   ├── supabase.ts               # Base Supabase client (service role)
│   ├── supabase-browser.ts       # Browser Supabase client
│   ├── supabase-server.ts        # Server-side Supabase client
│   ├── supabase-middleware.ts    # Middleware Supabase client
│   └── notifications.ts          # Push notification helpers
│
├── components/                   # React components
│   ├── ui/                       # Base UI primitives (buttons, inputs, cards, etc.)
│   ├── chat/                     # Chat/inbox components
│   ├── dashboard/                # Dashboard-specific widgets
│   ├── cart/                     # Cart components
│   ├── onboarding/               # Setup wizard components
│   ├── empty-states/             # Empty state illustrations
│   ├── feedback/                 # Feedback components
│   ├── providers/                # React providers
│   ├── setup/                    # Setup components
│   ├── FeatureGate.tsx           # Feature gating by plan
│   ├── NotificationButton.tsx    # Push notification UI
│   ├── PWAInstallPrompt.tsx      # PWA install prompt
│   ├── ServiceWorkerRegistration.tsx
│   └── UpgradePrompt.tsx         # Plan upgrade prompt
│
├── contexts/                     # React contexts (AuthContext)
├── hooks/                        # Custom React hooks
├── types/                        # TypeScript type definitions
├── middleware.ts                 # Auth + Rate limiting middleware
└── test/                         # Test utilities
```

---

## 🔑 Key Architecture Decisions

### Authentication
- **Supabase Auth** — Email/Password, Google OAuth, Facebook OAuth
- Middleware (`src/middleware.ts`) protects `/dashboard`, `/setup`, `/admin` routes
- Unauthenticated users are redirected to `/auth/login`

### AI Message Flow
1. Customer sends message via Messenger/Instagram DM
2. Meta webhook POSTs to `/api/webhook`
3. `WebhookService` verifies signature, saves message, loads shop config
4. `AI Router` gathers context (products, cart, customer memory)
5. Claude Haiku 5.5 generates response with tool use (search products, add to cart, create orders, check stock). Client + model live in `src/lib/ai/anthropicClient.ts`; Haiku 5.5 rejects `temperature`/`top_p`/`top_k` and assistant prefill; we run thinking off at `low` effort (`AI_REQUEST_DEFAULTS`)
6. Response is sent back via Meta Graph API

### Supabase Clients (4 variants)
| File | Used For |
|------|---------|
| `supabase-browser.ts` | Client-side React components |
| `supabase-server.ts` | Server Components, API routes (user context) |
| `supabase-middleware.ts` | Next.js middleware (session refresh) |
| `supabase.ts` | Service-role operations (admin, webhooks) |

### API Authentication
- All `/api/dashboard/*` endpoints require authenticated user
- Shop context is passed via `x-shop-id` header (from `localStorage.getItem('smarthub_active_shop_id')`)

### Subscription (Syncly plan) Payments
- One flow confirms them: `confirmSubscriptionPayment()` in `src/lib/billing/subscriptionActivation.ts`. The webhook, the `check-payments` cron, `/api/subscription/check-payment`, `/api/pay/[id]` and `/api/payment/status/[paymentId]` all call it after verifying with QPay
- Never set `payments.status = 'paid'` yourself on a `payment_type = 'subscription'` row. `paid` is written only after the plan is active, so a failed activation stays `pending` and the next cron run or QPay retry repairs it
- One payment activates a plan once: a claim in `payments.metadata.activation_claimed_at` serializes concurrent callers, `metadata.subscription_activated_at` marks it done, `metadata.activation_error` holds the last failure

### Rate Limiting (Middleware)
- **Strict**: `/api/chat`, `/api/ai` routes
- **Standard**: All other API routes
- **Webhook**: `/api/webhook`, `/api/subscription/webhook`, `/api/payment/webhook` (relaxed)

---

## 🗄️ Database (Supabase PostgreSQL)

- **58 migration files** in `supabase/migrations/`
- Row Level Security (RLS) enabled on all tables
- Key tables: `shops`, `products`, `product_variants`, `orders`, `order_items`, `customers`, `conversations`, `messages`, `carts`, `cart_items`, `subscriptions`, `plans`, `push_subscriptions`, `comment_automations`, `complaints`, `feedback`, `invoices`, `ai_analytics`, `landing_content`

### Database Naming Conventions
- Tables: `snake_case` plural (e.g., `order_items`)
- Columns: `snake_case` (e.g., `created_at`, `shop_id`)
- Functions: `snake_case` (e.g., `decrement_stock`)

---

## ⚙️ Configuration Files

| File | Purpose |
|------|---------|
| `next.config.ts` | Security headers (CSP, XSS, etc.), image domains, bundle analyzer |
| `vercel.json` | Deployment: sin1 region, CRON job (daily midnight), main branch only |
| `sentry.client.config.ts` | Client-side error tracking |
| `sentry.server.config.ts` | Server-side error tracking |
| `sentry.edge.config.ts` | Edge runtime error tracking |
| `vitest.config.ts` | Unit test config |
| `playwright.config.ts` | E2E test config |
| `tsconfig.json` | TypeScript config (`@/` path alias → `src/`) |
| `.github/workflows/ci.yml` | PR + `main` check: typecheck, unit tests, build. Dummy env only; no lint until its existing errors are fixed |

---

## 📐 Code Conventions

### Imports
- Use `@/` path alias for all internal imports (maps to `src/`)
- Example: `import { createSupabaseServerClient } from '@/lib/supabase-server'`

### Component Patterns
- React Server Components by default
- `"use client"` directive only when needed (interactivity, hooks)
- Tailwind CSS for styling (v4 — CSS-first config, no `tailwind.config.ts`)
- `lucide-react` for icons
- `sonner` for toast notifications
- `react-hook-form` + `zod` for forms

### API Route Patterns
- Use Next.js App Router route handlers (`route.ts`)
- Always validate input with Zod schemas from `lib/validations/`
- Return consistent error format: `{ error: string, details?: string[] }`
- Use `createSupabaseServerClient()` for user-context DB operations
- Use `createSupabaseClient()` (service role) for admin/webhook operations

### Error Handling
- Sentry for error tracking (auto-configured via `@sentry/nextjs`)
- API routes should catch errors and return appropriate HTTP status codes
- Use try/catch blocks in all API routes

---

## 🚫 DO NOT USE / ARCHIVED (Ignore These)

### Archived Migration Files (DO NOT apply)
- `supabase/skipped_migrations/` — Contains 2 deprecated Clerk-related migrations
- Any `.bak` file in `supabase/migrations/` (e.g., `20260115000000_fix_clerk_ids.sql.bak`, `20260118100000_webhook_jobs.sql.bak`, `20260119_create_storage.sql.bak`)

### Debug/Test Endpoints (Dev Only)
- `src/app/api/debug/` — Debug endpoints, not for production
- `src/app/api/debug-auth/` — Auth debug, not for production
- `src/app/test/` — Test pages
- `src/app/test-ui/` — UI test pages

### Deprecated Auth System
- The project previously used **Clerk** for authentication but migrated to **Supabase Auth**
- `skipped_migrations/` contains old Clerk-related migrations — DO NOT reference or use
- Any `clerk` references in the codebase are legacy and should not be followed

### Incomplete/Stub Features
These features have base code but are NOT fully implemented:
- **QPay/SocialPay payment integration** — Payment routes exist but integration is incomplete
- **Invoice PDF generation** — Route exists, PDF generation not fully built
- **Email notifications** — Resend SDK installed, not fully implemented
- **Excel export** — xlsx dependency exists, full UI not built
- **Instagram content publishing** — Only DM/comment replies, no post publishing
- **Multi-language** — `src/i18n/` supports `mn` (default) + `en`, but coverage is partial (most pages still hard-code Mongolian strings). Prefer `useTranslations()` from `LanguageContext` when adding new UI text

---

## 📚 Documentation (Reference)

Located in `docs/`:

| Doc | Path | Content |
|-----|------|---------|
| Architecture Overview | `docs/architecture/OVERVIEW.md` | Tech stack, data flow diagrams, module map |
| API Documentation | `docs/api/API_DOCUMENTATION.md` | All REST API endpoints |
| Setup Guide | `docs/guides/SETUP_GUIDE.md` | Initial installation, env setup |
| Deployment Guide | `docs/guides/DEPLOYMENT.md` | Vercel deployment steps |
| Facebook OAuth Setup | `docs/guides/FACEBOOK_OAUTH_SETUP.md` | FB/IG OAuth configuration |
| Frontend Dev Guide | `docs/guides/FRONTEND_DEVELOPER_GUIDE.md` | Frontend development guide |
| UI/UX Design System | `docs/design/UI_UX_DESIGN_SYSTEM.md` | Design tokens, component library |
| Advanced UI Components | `docs/design/ADVANCED_UI_COMPONENTS.md` | Complex component patterns |
| Meta App Review | `docs/meta-review/` | Meta submission docs (REFERENCE ONLY) |
| Business Reports | `docs/business/reports/` | Financial planning (REFERENCE ONLY) |
| Audit Plan | `docs/audit/AUDIT_PLAN.md` | Production audit checklist (REFERENCE ONLY) |

---

## 🧠 Skills (Agent Extensions)

Located in `skills/`:
- `skills/brand-identity/` — Brand identity guidelines
- `skills/code-review/` — Comprehensive code review with severity levels, security/logic/performance checks
- `skills/creating-skills/` — How to create new skills
- `skills/developing-ui/` — UI development patterns and standards

---

## 🌐 Environment Variables Required

```bash
# Supabase (REQUIRED)
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# Anthropic (REQUIRED)
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=claude-haiku-5-5   # optional override

# Facebook/Instagram (REQUIRED for social features)
FACEBOOK_APP_ID=
FACEBOOK_APP_SECRET=
FACEBOOK_PAGE_ACCESS_TOKEN=
FACEBOOK_VERIFY_TOKEN=
FACEBOOK_PAGE_ID=
INSTAGRAM_ACCESS_TOKEN=
INSTAGRAM_ACCOUNT_ID=

# Instagram Login API (for shops without a Facebook Page — see docs/meta-review/INSTAGRAM_LOGIN_REVIEW.md)
INSTAGRAM_APP_ID=                # Instagram-product app ID (separate from FACEBOOK_APP_ID)
INSTAGRAM_APP_SECRET=            # Doubles as webhook signing secret + OAuth token-exchange secret

# App URL
NEXT_PUBLIC_APP_URL=https://www.syncly.mn

# Push Notifications (VAPID)
NEXT_PUBLIC_VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_EMAIL=

# Sentry (optional)
SENTRY_DSN=
SENTRY_AUTH_TOKEN=

# Vertmon Hub lead push (optional — only the shops listed here are connected)
VERTMON_HUB_URL=https://www.vertmon.mn
VERTMON_HUB_SHOPS=   # JSON: {"<shops.id>":{"projectId":"<Hub projects.id>","secret":"<per-project key>"}}
```

---

## ⚠️ Important Notes for Agents

1. **Always check `middleware.ts`** before adding new routes — it controls auth protection and rate limiting
2. **Use the correct Supabase client** — browser vs server vs service-role matters
3. **Tailwind v4** uses CSS-first config — no `tailwind.config.ts` file, styles are in `globals.css`
4. **Port 4001** — Dev server runs on `localhost:4001`, not the default 3000
5. **Mongolian UI** — Default user-facing language is Mongolian; partial English translations live in `src/i18n/en.ts`. New UI should go through `useTranslations()` rather than hard-coding strings
6. **Path alias** — Always use `@/` for imports (resolves to `src/`)
7. **Vercel deployment** — Only `main` branch deploys, `sin1` region (Singapore)
8. **CRON** — Daily midnight job at `/api/cron/process-messages`. Daily 03:00 UTC IG-Login token refresh at `/api/cron/refresh-instagram-tokens`
9. **Two Instagram flows** — `shops.instagram_auth_type` discriminates: `'facebook_login'` (legacy, IG attached to FB Page) vs `'instagram_login'` (direct IG OAuth, no FB Page). Send fns in `src/lib/facebook/messenger.ts` accept an optional `authType` param that switches the Graph host between `graph.facebook.com` and `graph.instagram.com`. Webhook routes pass `igAuthType` derived from the shop. Default is `'facebook_login'` so existing callers and Messenger flows are unaffected
10. **Page/IG connection log** — DB trigger `log_shop_channel_change` writes every change of `shops.facebook_page_id` / `instagram_business_account_id` to `shop_channel_events` (migration `20261111120000`). When code changes those columns, wrap the update in `withChannelContext()` from `src/lib/shop/channelEvents.ts` so the row records *who* and *why* (`source`). Webhooks for a page with no active shop call `alertIfOrphanedChannel()`, which alerts the last owner + admins (24h throttle, max 3)
11. **Listing shops (үл хөдлөх / авто)** — `business_type` `realestate` (dedicated) and `realestate_auto` (auto + legacy) are "listing catalogs" (`isListingCatalog`). For these, every customer question is written to `listing_inquiries` by `recordInquiry()` (`src/lib/leads/inquiryLog.ts`, rule-based topics in `inquiryTopics.ts`, no LLM), and the AI stores buyer requirements in `customers.lead_profile` via the `save_lead_requirements` tool (`listingOnly`). The report is a pure function, `buildLeadInsights()` in `src/lib/leads/insights.ts`, served by `/api/dashboard/reports/lead-insights`. Lead stage still lives in `customers.tags` (`src/lib/dashboard/leadStages.ts`, one stage tag at a time via `withLeadStage`). Set it through `PUT /api/dashboard/customers/[id]/stage`, which also stores `lead_value` / `lead_lost_reason` and logs the move to `lead_activities`; the UI for it is `LeadPanel` inside the customers detail modal. Migration `20261129120000` — all writers degrade silently until it is applied
12. **Button flows (ManyChat-style)** — `chat_flows.graph` is drawn in the canvas editor (`/dashboard/flows`, `@xyflow/react`). Decisions are in `src/lib/flows/engine.ts` (pure, unit-tested); `runtime.ts` does DB + Meta sends. The webhook calls `beginFlowTurn()` before the AI on text messages and `handleFlowClick()` for `FLOW:<flowId>:<nodeId>:<buttonId>` postbacks. Rule the owner chose: free text mid-flow is answered by the AI, then `afterAi()` re-offers the waiting buttons; an unconnected button hands its label to the AI. Migration `20261129130000`
13. **Vertmon Hub lead push** — `src/lib/integrations/vertmonHub.ts`. Only shops listed in `VERTMON_HUB_SHOPS` are connected (owner decision: specific projects only); for every other shop `syncLeadToHub()` returns before touching the DB. It runs at the end of each chat turn (webhook text/postback, flow turns, batched cron, comment leads): once the customer has a phone it POSTs name, phone, `lead_profile`, asked listings and recent questions to the Hub's `/api/integrations/syncly/leads` with that project's Bearer key. It re-sends only when the fingerprint changes (questions are excluded on purpose) and stores state in `customers.hub_sync` (migration `20261129140000`; without the column it refuses to send). Failures never block a reply; `retryFailedHubSyncs()` runs on the `agent-scheduler` cron. One-way: Hub status does not come back. Hub side: `aagii9912/Vertmonhub`, `docs/features/SYNCLY-LEAD-INTAKE-2026-11-29.md`
