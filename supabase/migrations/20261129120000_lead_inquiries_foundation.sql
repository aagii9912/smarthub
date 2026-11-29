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
