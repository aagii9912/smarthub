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
