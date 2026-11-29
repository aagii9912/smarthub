-- ============================================================================
-- Syncly — 2026-11-29-ний хүлээгдэж буй migration-ууд (Supabase SQL Editor-т хуулж тавих)
-- ============================================================================
--
-- Энэ файл нь ДООРХ 3 migration-ыг нэг дор, дарааллаар нь агуулна:
--   1. 20261129120000_lead_inquiries_foundation.sql  — асуулт бүртгэх, лидийн түүх, шаардлага
--   2. 20261129130000_chat_flows.sql                 — товчтой мессежийн урсгал
--   3. 20261129140000_customers_hub_sync.sql         — Vertmon Hub руу илгээсэн төлөв
--
-- ⚠️  Энэ бол migration ФАЙЛ БИШ — `supabase db push` үүнийг авахгүй. Зөвхөн гараар
--     хуулах зориулалттай. Эх файлууд supabase/migrations/ дотор хэвээр.
--
-- Хэрхэн ажиллуулах:
--   Supabase Dashboard → SQL Editor → New query → бүгдийг хуулж тавиад → Run
--
-- Бүх мэдэгдэл ИДЕМПОТЕНТ: хэдэн ч удаа ажиллуулж болно. Юу ч устгахгүй, байгаа
-- өгөгдөлд халдахгүй. Хамрах хүрээ: 4 шинэ хүснэгт (listing_inquiries,
-- lead_activities, chat_flows, chat_flow_events), customers-т 5 шинэ багана
-- (lead_profile, lead_value, lead_lost_reason, flow_state, hub_sync).
-- ============================================================================



-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261129120000_lead_inquiries_foundation.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- ============================================================================
-- Лидийн бизнесийн (үл хөдлөх, авто) тайлангийн суурь өгөгдөл
-- ============================================================================
--
-- ЯАГААД: тайлан "хэдэн сонирхогч ирсэн"-ээс цааш "юу асуусан, аль зарыг
-- асуусан, ямар байр хайж байна, аль шатанд гацсан" гэдгийг харуулах ёстой.
-- Гэтэл эдгээр нь хаана ч бүтэцтэй хадгалагддаггүй байсан:
--   • chat_history.intent → дэлгүүрийн ангилал (үлдэгдэл, хүргэлт), зартай холбоогүй
--   • төсөв / дүүрэг / өрөө → customers.ai_memory дахь чөлөөт түлхүүр
--   • үе шат → customers.tags, хэзээ шилжсэн түүхгүй
--
-- ЮУ НЭМНЭ:
--   1. listing_inquiries  — асуулт бүр: хэн, аль зар, ямар сэдэв, AI хариулсан эсэх
--   2. lead_activities    — лидийн түүх: шат солилт, дуудлага, тэмдэглэл
--   3. customers.lead_profile / lead_value / lead_lost_reason
--   4. plans.enabled_tools override-той багцад save_lead_requirements нэмнэ
--
-- Бүх мэдэгдэл ИДЕМПОТЕНТ. Байгаа өгөгдөлд халдахгүй, юу ч устгахгүй.
-- Supabase SQL Editor-т бүхлээр нь хуулж ажиллуулж болно.
-- ============================================================================


-- ── 1. listing_inquiries ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.listing_inquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,

  -- Харилцагч устгагдвал түүний асуултын текст хамт устана (хувийн мэдээлэл).
  customer_id UUID REFERENCES public.customers(id) ON DELETE CASCADE,
  -- Зар устгагдсан ч асуулт сэдвийн тоололд үлдэнэ.
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  -- Эх мессеж. Backfill-ийг дахин ажиллуулахад давхардуулахгүй түлхүүр.
  chat_history_id UUID REFERENCES public.chat_history(id) ON DELETE SET NULL,

  -- Гол сэдэв (тоолох, шүүхэд) + мессежид таарсан бүх сэдэв.
  topic TEXT NOT NULL,
  topics TEXT[] NOT NULL DEFAULT '{}',
  -- Хэрэглэгчийн яг бичсэн асуулт (500 тэмдэгтээр тасална).
  question TEXT NOT NULL,

  -- 'dm' = чөлөөт мессеж · 'button' = товч / postback · 'comment' = сэтгэгдэл
  channel TEXT NOT NULL DEFAULT 'dm'
    CHECK (channel IN ('dm', 'button', 'comment')),
  platform TEXT,

  -- false = AI хариулж чадалгүй менежерт шилжүүлсэн → мэдлэгийн цоорхой.
  answered BOOLEAN NOT NULL DEFAULT true,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Хэсэгчилсэн (WHERE ...) индекс БИШ: PostgREST-ийн upsert нь ON CONFLICT-д
-- predicate дамжуулдаггүй тул хэсэгчилсэн индексийг таньж чадахгүй. NULL-ууд
-- UNIQUE индекст хоорондоо мөргөлддөггүй тул энгийн индекс хангалттай.
CREATE UNIQUE INDEX IF NOT EXISTS uq_listing_inquiries_chat_history
  ON public.listing_inquiries(chat_history_id);

CREATE INDEX IF NOT EXISTS idx_listing_inquiries_shop_created
  ON public.listing_inquiries(shop_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_listing_inquiries_shop_product
  ON public.listing_inquiries(shop_id, product_id, created_at DESC)
  WHERE product_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_listing_inquiries_customer
  ON public.listing_inquiries(customer_id, created_at DESC);

ALTER TABLE public.listing_inquiries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own listing_inquiries" ON public.listing_inquiries;
CREATE POLICY "Users can view own listing_inquiries"
  ON public.listing_inquiries FOR SELECT
  USING (
    shop_id IN (
      SELECT id FROM public.shops WHERE user_id = (SELECT auth.uid())::text
    )
  );

DROP POLICY IF EXISTS "Service role full access to listing_inquiries" ON public.listing_inquiries;
CREATE POLICY "Service role full access to listing_inquiries"
  ON public.listing_inquiries FOR ALL
  USING (auth.role() = 'service_role');

COMMENT ON TABLE public.listing_inquiries IS 'One row per customer question in a listing (үл хөдлөх / авто) shop: topic, listing, whether the AI could answer. Feeds the "Юу асуусан бэ" report.';
COMMENT ON COLUMN public.listing_inquiries.topic IS 'Primary topic key — see src/lib/leads/inquiryTopics.ts (price, mortgage, location, ...)';
COMMENT ON COLUMN public.listing_inquiries.answered IS 'false when the AI deferred to a manager instead of answering — a knowledge gap the shop can close';


-- ── 2. lead_activities ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.lead_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,

  type TEXT NOT NULL
    CHECK (type IN ('note', 'call', 'stage_change', 'viewing', 'system')),
  body TEXT,
  -- stage_change: {from, to, reason}
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,

  actor_type TEXT NOT NULL DEFAULT 'user'
    CHECK (actor_type IN ('user', 'ai', 'system')),
  actor_id UUID,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lead_activities_customer
  ON public.lead_activities(customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_lead_activities_shop_type
  ON public.lead_activities(shop_id, type, created_at DESC);

ALTER TABLE public.lead_activities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own lead_activities" ON public.lead_activities;
CREATE POLICY "Users can view own lead_activities"
  ON public.lead_activities FOR SELECT
  USING (
    shop_id IN (
      SELECT id FROM public.shops WHERE user_id = (SELECT auth.uid())::text
    )
  );

DROP POLICY IF EXISTS "Service role full access to lead_activities" ON public.lead_activities;
CREATE POLICY "Service role full access to lead_activities"
  ON public.lead_activities FOR ALL
  USING (auth.role() = 'service_role');

COMMENT ON TABLE public.lead_activities IS 'Per-lead history: stage changes, off-platform calls, notes. Gives the funnel report time-in-stage and lost reasons.';


-- ── 3. customers: бүтэцтэй шаардлага, гэрээний дүн, алдсан шалтгаан ──────────
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS lead_profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS lead_value NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS lead_lost_reason TEXT;

COMMENT ON COLUMN public.customers.lead_profile IS 'Structured buyer requirements captured by the AI (save_lead_requirements): purpose, property_type, districts, rooms, budget_min/max, payment_method, timeline';
COMMENT ON COLUMN public.customers.lead_value IS 'Deal value in MNT once known (set when the lead is marked won)';
COMMENT ON COLUMN public.customers.lead_lost_reason IS 'Why the lead was marked "Татгалзсан"';


-- ── 4. Шинэ AI tool-ыг override-той багцад нээнэ ────────────────────────────
-- plans.enabled_tools NULL бол код дахь анхдагч жагсаалт (plans.ts) хүчинтэй —
-- тэнд аль хэдийн нэмэгдсэн. Харин admin override тавьсан багцад гараар
-- нэмэхгүй бол tool хэзээ ч AI-д очихгүй.
UPDATE public.plans
SET enabled_tools = array_append(enabled_tools, 'save_lead_requirements')
WHERE enabled_tools IS NOT NULL
  AND 'collect_contact_info' = ANY (enabled_tools)
  AND NOT ('save_lead_requirements' = ANY (enabled_tools));


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261129130000_chat_flows.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- ============================================================================
-- Товчтой мессежийн урсгал (ManyChat маягийн)
-- ============================================================================
--
-- Эзэн canvas дээр алхмуудаа зурж холбоно; харилцагч товч дарахад урсгал
-- дараагийн алхам руу шилжинэ. Чөлөөт текст ирвэл AI хариулж, урсгал зогссон
-- газраасаа үргэлжилнэ.
--
--   1. chat_flows            — урсгал: нэр, эхлэх нөхцөл, граф (JSONB)
--   2. chat_flow_events      — алхамд орсон / товч дарсан бүртгэл (статистик)
--   3. customers.flow_state  — харилцагч урсгалын аль алхам дээр хүлээж байна
--
-- Бүх мэдэгдэл ИДЕМПОТЕНТ. Байгаа өгөгдөлд халдахгүй, юу ч устгахгүй.
-- Supabase SQL Editor-т бүхлээр нь хуулж ажиллуулж болно.
-- ============================================================================


-- ── 1. chat_flows ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.chat_flows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT false,

  -- 'first_message' = харилцагчийн анхны мессеж · 'keyword' = түлхүүр үг ·
  -- 'manual' = өөрөө эхлэхгүй (ноорог / нөөц)
  trigger_type TEXT NOT NULL DEFAULT 'first_message'
    CHECK (trigger_type IN ('first_message', 'keyword', 'manual')),
  trigger_keywords TEXT[] NOT NULL DEFAULT '{}',

  -- {nodes: [{id, type, position, data}], edges: [{id, source, sourceHandle, target}]}
  -- Хэлбэрийг src/lib/flows/types.ts дахь flowGraphSchema шалгана.
  graph JSONB NOT NULL DEFAULT '{"nodes": [], "edges": []}'::jsonb,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Мессеж бүр дээр "энэ дэлгүүрт идэвхтэй урсгал байна уу" гэж асуудаг.
CREATE INDEX IF NOT EXISTS idx_chat_flows_shop_active
  ON public.chat_flows(shop_id)
  WHERE is_active;

CREATE INDEX IF NOT EXISTS idx_chat_flows_shop_updated
  ON public.chat_flows(shop_id, updated_at DESC);

ALTER TABLE public.chat_flows ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own chat_flows" ON public.chat_flows;
CREATE POLICY "Users can view own chat_flows"
  ON public.chat_flows FOR SELECT
  USING (
    shop_id IN (
      SELECT id FROM public.shops WHERE user_id = (SELECT auth.uid())::text
    )
  );

DROP POLICY IF EXISTS "Service role full access to chat_flows" ON public.chat_flows;
CREATE POLICY "Service role full access to chat_flows"
  ON public.chat_flows FOR ALL
  USING (auth.role() = 'service_role');

COMMENT ON TABLE public.chat_flows IS 'Button-message flows drawn on a canvas (ManyChat-style). Runs alongside the AI: free text is answered by the AI and the flow resumes.';
COMMENT ON COLUMN public.chat_flows.graph IS 'Flow graph {nodes, edges}; validated by flowGraphSchema in src/lib/flows/types.ts';


-- ── 2. chat_flow_events ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.chat_flow_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  flow_id UUID NOT NULL REFERENCES public.chat_flows(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES public.customers(id) ON DELETE CASCADE,

  -- 'enter' = алхамд орсон · 'click' = товч дарсан
  event TEXT NOT NULL CHECK (event IN ('enter', 'click')),
  node_id TEXT NOT NULL,
  button_id TEXT,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_flow_events_flow_created
  ON public.chat_flow_events(flow_id, created_at DESC);

ALTER TABLE public.chat_flow_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own chat_flow_events" ON public.chat_flow_events;
CREATE POLICY "Users can view own chat_flow_events"
  ON public.chat_flow_events FOR SELECT
  USING (
    shop_id IN (
      SELECT id FROM public.shops WHERE user_id = (SELECT auth.uid())::text
    )
  );

DROP POLICY IF EXISTS "Service role full access to chat_flow_events" ON public.chat_flow_events;
CREATE POLICY "Service role full access to chat_flow_events"
  ON public.chat_flow_events FOR ALL
  USING (auth.role() = 'service_role');

COMMENT ON TABLE public.chat_flow_events IS 'Per-step funnel of a chat flow: how many people reached each node and tapped each button.';


-- ── 3. customers.flow_state ─────────────────────────────────────────────────
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS flow_state JSONB;

COMMENT ON COLUMN public.customers.flow_state IS 'Where this customer is waiting inside a chat flow: {flow_id, node_id, at, resends}. NULL = not in a flow.';


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261129140000_customers_hub_sync.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- ============================================================================
-- Vertmon Hub холболт: харилцагч бүрийн илгээлтийн төлөв
-- ============================================================================
--
-- Vertmon Hub-тай холбосон дэлгүүрт (VERTMON_HUB_SHOPS env) утсаа үлдээсэн
-- сонирхогч Hub-ийн лид болж илгээгддэг (src/lib/integrations/vertmonHub.ts).
-- Энэ багана нь "юу илгээсэн, амжилттай болсон уу"-г хадгална:
--
--   {status: 'ok'|'failed', lead_id, hash, at, attempts, error}
--
--   • hash     — сүүлд амжилттай илгээсэн мэдээллийн хурууны хээ; өөрчлөгдөөгүй бол
--                дахин илгээхгүй (мессеж бүрт Hub руу хандахаас сэргийлнэ)
--   • failed   — cron (agent-scheduler) дахин оролдоно
--
-- Холболтгүй дэлгүүрт энэ багана хэзээ ч бөглөгдөхгүй. Багана байхгүй үед код
-- илгээхээс татгалздаг (төлөв хадгалах газаргүй бол мессеж бүрт дахин илгээнэ).
--
-- ИДЕМПОТЕНТ. Байгаа өгөгдөлд халдахгүй. Supabase SQL Editor-т хуулж ажиллуулна.
-- ============================================================================

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS hub_sync JSONB;

-- Дахин оролдох cron: зөвхөн амжилтгүй мөрүүд (маш цөөн) — жижиг хэсэгчилсэн индекс.
CREATE INDEX IF NOT EXISTS idx_customers_hub_sync_failed
  ON public.customers(shop_id)
  WHERE hub_sync->>'status' = 'failed';

COMMENT ON COLUMN public.customers.hub_sync IS 'Vertmon Hub lead push state for this customer: {status, lead_id, hash, at, attempts, error}. NULL = never sent (shop not connected, or no phone yet).';
