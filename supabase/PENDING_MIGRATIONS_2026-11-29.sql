-- ============================================================================
-- Syncly — хүлээгдэж буй migration-ууд (Supabase SQL Editor-т хуулж тавих)
-- 2026-11-29
-- ============================================================================
--
-- ЯАГААД ХОЁР ХЭСЭГ:
--
--   A. 2026-10-10 … 2026-11-11-ний 6 migration. Эдгээрийн код production-д аль хэдийн
--      гарсан боловч ядаж нэг нь тавигдаагүй нь production-ий логоос харагдсан:
--      `/api/cron/agent-scheduler` 5 минут тутам "Could not find the table
--      'public.shop_agents'" гэж унаж байна (= 20261010150000 тавигдаагүй).
--      Мөн 20261010140000 тавигдаагүй бол шинэ «Үл хөдлөх хөрөнгө» бизнесийн төрлийг
--      сонгоход DB татгалзана. Аль нь тавигдсаныг гаднаас мэдэх боломжгүй тул
--      бүгдийг оруулав — тавигдсан хэсгүүд алгасагдана.
--
--   B. 2026-11-29-ний 3 шинэ migration (асуулт бүртгэх, товчтой урсгал, Vertmon Hub).
--
-- ⚠️  Энэ бол migration ФАЙЛ БИШ — `supabase db push` үүнийг авахгүй. Зөвхөн гараар
--     хуулах зориулалттай. Эх файлууд supabase/migrations/ дотор хэвээр.
--
-- Хэрхэн ажиллуулах:
--   Supabase Dashboard → SQL Editor → New query → бүгдийг хуулж тавиад → Run
--
-- Бүх мэдэгдэл ИДЕМПОТЕНТ: хэдэн ч удаа ажиллуулж болно. Юу ч устгахгүй.
-- ============================================================================



-- ████████████████████████  A. 2026-10-10 … 2026-11-11  ████████████████████████


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261010120000_fix_reserve_stock_search_path.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- Fix: reserve_stock fails with 42P01 `relation "products" does not exist`
--
-- 20260322145100_fix_linter_warnings.sql ran
--   ALTER FUNCTION public.reserve_stock(UUID, INT) SET search_path = '';
-- to silence the function_search_path_mutable linter warning, but the body
-- (20260322140000_atomic_stock_reservation.sql) referenced `products` without
-- a schema. With an empty search_path that name no longer resolves, so every
-- call errors out. In production this blocks every AI-created order
-- (createOrder.ts → "Үлдэгдэл хүрэлцэхгүй байна") and every reservation
-- adjust/release in updateOrder.ts.
--
-- Recreate the function with schema-qualified table names and keep
-- `SET search_path = ''` so the linter fix still holds. Logic is unchanged,
-- including the negative-quantity path the app uses to release a reservation.
--
-- CREATE OR REPLACE keeps the existing owner and grants; the GRANT below is
-- only there so this file is self-contained. Idempotent: safe to re-run.

CREATE OR REPLACE FUNCTION public.reserve_stock(p_product_id UUID, p_quantity INT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    available_qty INT;
BEGIN
    -- Lock the row and check available stock atomically
    SELECT stock - COALESCE(reserved_stock, 0)
    INTO available_qty
    FROM public.products
    WHERE id = p_product_id
    FOR UPDATE;

    IF available_qty IS NULL THEN
        RETURN FALSE; -- Product not found
    END IF;

    IF available_qty >= p_quantity THEN
        UPDATE public.products
        SET reserved_stock = COALESCE(reserved_stock, 0) + p_quantity
        WHERE id = p_product_id;
        RETURN TRUE;
    END IF;

    RETURN FALSE; -- Not enough stock
END;
$$;

GRANT EXECUTE ON FUNCTION public.reserve_stock(UUID, INT) TO service_role;

-- Verify after applying:
--   SELECT proconfig FROM pg_proc WHERE oid = 'public.reserve_stock(uuid, int)'::regprocedure;
--     → {"search_path=\"\""}
--   SELECT public.reserve_stock('<an existing products.id>', 0);
--     → true (reserves 0, so it changes nothing)


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261010130000_customers_last_inbound_at.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- customers.last_inbound_at — үйлчлүүлэгч хамгийн сүүлд ӨӨРӨӨ DM/postback
-- илгээсэн хугацаа.
--
-- Meta-гийн 24 цагийн мессежийн цонхыг тооцоход зориулав. `last_contact_at`
-- нь эзний гар хариулт (chat_history.message = '') болон comment-ийн мөрөөр
-- ч шинэчлэгддэг тул цонх тооцоход найдваргүй. Operator runtime-ийн deliver()
-- энэ баганаар "энгийн мессеж / Utility Message / эзэнд даалгавар" сонгоно.
--
-- Тэмдэглэл: process-messages cron-оор batch хийгдсэн мессеж cron ажилласан
-- цагаар бичигддэг тул энэ утга бодит цагаас хожуу байж болно. deliver() нь
-- Meta-гийн цонхны алдааг барьж эзэнд даалгавар болгон буцдаг тул аюулгүй.
--
-- Idempotent: дахин ажиллуулахад аюулгүй.

ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS last_inbound_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_customers_shop_last_inbound
  ON public.customers (shop_id, last_inbound_at);

CREATE OR REPLACE FUNCTION public.update_customer_last_inbound()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_at TIMESTAMPTZ := COALESCE(NEW.created_at, now());
BEGIN
    IF NEW.customer_id IS NOT NULL
       AND NEW.message IS NOT NULL
       AND NEW.message <> ''
       AND NEW.message NOT LIKE '[FB Comment]%'
       AND NEW.message NOT LIKE '[IG Comment]%' THEN
        UPDATE public.customers
           SET last_inbound_at = GREATEST(COALESCE(last_inbound_at, v_at), v_at)
         WHERE id = NEW.customer_id;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_update_last_inbound ON public.chat_history;
CREATE TRIGGER trigger_update_last_inbound
    AFTER INSERT ON public.chat_history
    FOR EACH ROW
    EXECUTE FUNCTION public.update_customer_last_inbound();

-- Backfill: одоо байгаа chat_history-оос
UPDATE public.customers c
   SET last_inbound_at = h.last_at
  FROM (
    SELECT customer_id, MAX(created_at) AS last_at
      FROM public.chat_history
     WHERE customer_id IS NOT NULL
       AND message IS NOT NULL
       AND message <> ''
       AND message NOT LIKE '[FB Comment]%'
       AND message NOT LIKE '[IG Comment]%'
     GROUP BY customer_id
  ) h
 WHERE c.id = h.customer_id
   AND c.last_inbound_at IS NULL;

-- Verify after applying:
--   SELECT count(*) FILTER (WHERE last_inbound_at IS NOT NULL) FROM public.customers;
--   INSERT INTO public.chat_history (shop_id, customer_id, message, response)
--     VALUES ('<shop>', '<customer>', 'test', NULL);  -- → last_inbound_at ≈ now()


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261010131000_shop_message_templates.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- shop_message_templates — дэлгүүр бүрийн Meta Messenger Utility Message template.
--
-- Meta 2026-04-27-оос CONFIRMED_EVENT_UPDATE / POST_PURCHASE_UPDATE /
-- ACCOUNT_UPDATE message tag-ийг хассан (error 100). 24 цагийн цонхны гадна
-- захиалга/төлбөрийн мэдэгдэл илгээх цорын ганц зөвшөөрөгдсөн зам нь Page-ийн
-- өөрийн UTILITY template (permission: page_utility_messaging).
--
-- Template-ийн текст, параметрийн нэрийг код (src/lib/operator/utilityTemplates.ts)
-- тодорхойлно; энэ хүснэгт зөвхөн тухайн Page дээр үүсгэсэн template-ийн нэр,
-- хэл, Meta-гийн төлөвийг хадгална. Approved мөр байхгүй бол deliver()
-- эзэнд мэдэгдэл рүү буцна.
--
-- Бичих нь зөвхөн service role-оор (template үүсгэх API, webhook
-- `message_template_status_update`). Эзэн зөвхөн уншина.
-- Idempotent.

CREATE TABLE IF NOT EXISTS public.shop_message_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  template_name TEXT NOT NULL,
  language TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'paused', 'disabled')),
  meta_template_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, purpose)
);

CREATE OR REPLACE FUNCTION public.set_shop_message_templates_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS shop_message_templates_updated_at_trg ON public.shop_message_templates;
CREATE TRIGGER shop_message_templates_updated_at_trg
  BEFORE UPDATE ON public.shop_message_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_shop_message_templates_updated_at();

ALTER TABLE public.shop_message_templates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop owners read own message templates" ON public.shop_message_templates;
CREATE POLICY "Shop owners read own message templates"
  ON public.shop_message_templates FOR SELECT
  USING (
    -- shops.user_id нь TEXT тул auth.uid()::text (20260617000000_salon_staff.sql-ийн хэв маяг)
    shop_id IN (SELECT id FROM public.shops WHERE user_id = auth.uid()::text)
    OR shop_id IN (SELECT shop_id FROM public.shop_members WHERE user_id = auth.uid() AND status = 'active')
  );


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261010140000_relax_business_type_check.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- shops.business_type CHECK-ийг жагсаалтаас формат шалгалт болгоно.
--
-- Салбарууд одоо кодын Industry Pack registry-д (src/lib/industry-packs/)
-- тодорхойлогддог бөгөөд зөвшөөрөгдсөн утгыг API (`isBusinessType`) шалгана.
-- Хуучин `IN (...)` жагсаалт нь шинэ pack бүрт migration шаардаж, кодтой
-- гараар sync хийх ёстой байсан (20260430110000_ai_agent_roles.sql).
-- Одоо DB зөвхөн утга нь pack id хэлбэртэй эсэхийг шалгана.
--
-- Одоо байгаа бүх 9 утга энэ хэлбэрт тохирно. Idempotent.

ALTER TABLE public.shops
  DROP CONSTRAINT IF EXISTS shops_business_type_check;

ALTER TABLE public.shops
  ADD CONSTRAINT shops_business_type_check
    CHECK (business_type IS NULL OR business_type ~ '^[a-z][a-z0-9_]{1,39}$');


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261010150000_operator_runtime.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- Operator runtime — идэвхтэй (proactive) агентуудын хамгийн бага суурь.
--
-- docs/architecture/UNIFIED_AGENT_GARDEN_ARCHITECTURE.md-ийн нэршлийг дагана:
--   shop_agents — дэлгүүр бүрийн асаасан automation, горим, тохиргоо
--   agent_runs  — нэг дор: ажлын дараалал + аудит лог + эзний зөвшөөрлийн inbox
--
-- agent_slug = '<pack>.<automation>' (жишээ: 'beauty.reminder_24h').
-- Automation-ы логик кодод (src/lib/operator/automations/); энд зөвхөн төлөв.
--
-- Давхардлаас хамгаалалт:
--   * idempotency_key UNIQUE — нэг subject-д нэг цонхонд нэг л run (ON CONFLICT DO NOTHING)
--   * claim_agent_runs() — FOR UPDATE SKIP LOCKED; хоёр cron tick зэрэг ажилласан ч
--     нэг run-ийг хоёр удаа авахгүй. 10 минутаас удаан 'running' байгаа (timeout-д
--     унасан) run-ийг дахин авна.
--
-- Бичих нь зөвхөн service role-оор (dispatcher, dashboard API). Эзэн уншина.
-- Idempotent.

-- ── shop_agents ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.shop_agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  agent_slug TEXT NOT NULL
    CHECK (agent_slug ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
  enabled BOOLEAN NOT NULL DEFAULT true,
  mode TEXT NOT NULL DEFAULT 'approve'
    CHECK (mode IN ('auto', 'approve')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, agent_slug)
);

CREATE INDEX IF NOT EXISTS idx_shop_agents_enabled_last_run
  ON public.shop_agents (last_run_at NULLS FIRST)
  WHERE enabled;

-- ── agent_runs ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  agent_slug TEXT NOT NULL,
  trigger_kind TEXT NOT NULL
    CHECK (trigger_kind IN ('schedule', 'event', 'manual', 'chat')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'awaiting_approval', 'sent', 'skipped', 'failed', 'rejected')),
  subject_type TEXT,
  subject_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB,
  error TEXT,
  attempts INT NOT NULL DEFAULT 0,
  tokens_used INT NOT NULL DEFAULT 0,
  credit_cost NUMERIC(12, 4) NOT NULL DEFAULT 0,
  model TEXT,
  scheduled_for TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_claimable
  ON public.agent_runs (scheduled_for)
  WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS idx_agent_runs_shop_created
  ON public.agent_runs (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_runs_shop_awaiting
  ON public.agent_runs (shop_id)
  WHERE status = 'awaiting_approval';

-- ── updated_at ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_shop_agents_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS shop_agents_updated_at_trg ON public.shop_agents;
CREATE TRIGGER shop_agents_updated_at_trg
  BEFORE UPDATE ON public.shop_agents
  FOR EACH ROW EXECUTE FUNCTION public.set_shop_agents_updated_at();

-- ── claim RPC ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_agent_runs(
  p_limit INT,
  p_stale_after INTERVAL DEFAULT INTERVAL '10 minutes'
)
RETURNS SETOF public.agent_runs
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.agent_runs r
     SET status = 'running',
         started_at = now(),
         attempts = r.attempts + 1
   WHERE r.id IN (
     SELECT q.id
       FROM public.agent_runs q
      WHERE (q.status = 'queued' AND q.scheduled_for <= now())
         OR (q.status = 'running' AND q.started_at < now() - p_stale_after)
      ORDER BY q.scheduled_for
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
   )
  RETURNING r.*;
$$;

REVOKE ALL ON FUNCTION public.claim_agent_runs(INT, INTERVAL) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_agent_runs(INT, INTERVAL) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_agent_runs(INT, INTERVAL) TO service_role;

-- ── RLS (shop team read-only) ───────────────────────────────────────
-- shops.user_id нь TEXT тул auth.uid()::text (20260617000000_salon_staff.sql-ийн хэв маяг)
ALTER TABLE public.shop_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop team reads own agents" ON public.shop_agents;
CREATE POLICY "Shop team reads own agents"
  ON public.shop_agents FOR SELECT
  USING (
    shop_id IN (SELECT id FROM public.shops WHERE user_id = auth.uid()::text)
    OR shop_id IN (SELECT shop_id FROM public.shop_members WHERE user_id = auth.uid() AND status = 'active')
  );

DROP POLICY IF EXISTS "Shop team reads own agent runs" ON public.agent_runs;
CREATE POLICY "Shop team reads own agent runs"
  ON public.agent_runs FOR SELECT
  USING (
    shop_id IN (SELECT id FROM public.shops WHERE user_id = auth.uid()::text)
    OR shop_id IN (SELECT shop_id FROM public.shop_members WHERE user_id = auth.uid() AND status = 'active')
  );

-- Verify after applying:
--   SELECT * FROM public.claim_agent_runs(5);   -- as service_role → [] on an empty table
--   INSERT INTO public.agent_runs (shop_id, agent_slug, trigger_kind, idempotency_key)
--     VALUES ('<shop>', 'beauty.reminder_24h', 'schedule', 'k1');
--   -- same key again → unique_violation (dispatcher uses ON CONFLICT DO NOTHING)


-- ╔══════════════════════════════════════════════════════════════════════════╗
-- ║ 20261111120000_shop_channel_events.sql
-- ╚══════════════════════════════════════════════════════════════════════════╝

-- shop_channel_events — дэлгүүрийн Facebook page / Instagram холболтын өөрчлөлтийн лог.
--
-- Яагаад: 2026-10-09-нд ИТО Монголиа дэлгүүрийн facebook_page_id/name/token
-- NULL болж, AI 33 хоног хариулаагүй. Хэн, аль замаар салгасныг тогтоох
-- ямар ч ул мөр байгаагүй (shops-д updated_at байхгүй, Vercel лог ~1 хоног).
--
-- Энэ migration:
--   1. shop_channel_events — append-only лог (connected / disconnected / changed).
--   2. shops.channel_change_context — апп UPDATE-тэй хамт "хэн, яагаад"-ыг
--      дамжуулдаг нэг удаагийн JSONB. Trigger уншаад шууд NULL болгоно
--      (хэзээ ч хадгалагдахгүй).
--   3. Trigger — facebook_page_id / instagram_business_account_id өөрчлөгдөх
--      БҮРД (API, SQL editor, ирээдүйн код — аль ч замаар) мөр бичнэ. Context
--      дамжуулаагүй бол source = NULL, db_role нь замыг илтгэнэ
--      (service_role = API, postgres = SQL editor).
--   4. orphan_alerted_at / orphan_alert_count — салгагдсан page-ээс webhook
--      ирсээр байвал эзэмшигч/admin-д 24 цагт нэг удаа, нийт 3 хүртэл
--      мэдэгдэх throttle (src/lib/shop/channelEvents.ts).
--
-- Лог бичих алдаа shops UPDATE-ийг ХЭЗЭЭ Ч зогсоохгүй (EXCEPTION → WARNING).
-- Бичих нь зөвхөн trigger + service role. Дэлгүүрийн баг зөвхөн уншина.
-- Idempotent.

CREATE TABLE IF NOT EXISTS public.shop_channel_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('facebook', 'instagram')),
  action TEXT NOT NULL CHECK (action IN ('connected', 'disconnected', 'changed')),
  old_account_id TEXT,
  new_account_id TEXT,
  old_account_name TEXT,
  new_account_name TEXT,
  -- 'owner_disconnect' | 'claimed_by_other_shop' | 'settings_update' | NULL (тодорхойгүй зам)
  source TEXT,
  actor_user_id TEXT,
  -- claimed_by_other_shop үед page-ийг авсан дэлгүүр
  related_shop_id UUID,
  db_role TEXT,
  orphan_alerted_at TIMESTAMPTZ,
  -- Нэг салгалтад хамгийн ихдээ 3 мэдэгдэл (өдөрт 1) — санаатай салгасан
  -- дэлгүүрийг үүрд спамдахгүй.
  orphan_alert_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shop_channel_events_shop
  ON public.shop_channel_events (shop_id, created_at DESC);

-- Webhook "No active shop found" үед тухайн page/IG ID-г хамгийн сүүлд
-- эзэмшиж байсан дэлгүүрийг хайна.
CREATE INDEX IF NOT EXISTS idx_shop_channel_events_old_account
  ON public.shop_channel_events (old_account_id, created_at DESC)
  WHERE old_account_id IS NOT NULL;

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS channel_change_context JSONB;

COMMENT ON COLUMN public.shops.channel_change_context IS
  'Write-only, one-shot: app passes {source, actor_user_id, related_shop_id} with a page/IG UPDATE; log_shop_channel_change() reads it into shop_channel_events and resets it to NULL.';

CREATE OR REPLACE FUNCTION public.log_shop_channel_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ctx JSONB := NEW.channel_change_context;
  v_source TEXT;
  v_actor TEXT;
  v_related UUID;
  v_old_fb TEXT;
  v_new_fb TEXT;
  v_old_ig TEXT;
  v_new_ig TEXT;
BEGIN
  -- Context нь нэг удаагийнх: BEFORE UPDATE-д шууд цэвэрлэнэ.
  IF TG_OP = 'UPDATE' THEN
    NEW.channel_change_context := NULL;
  END IF;

  BEGIN
    v_source := ctx->>'source';
    v_actor := COALESCE(ctx->>'actor_user_id', auth.uid()::text);
    BEGIN
      v_related := NULLIF(ctx->>'related_shop_id', '')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_related := NULL;
    END;

    IF TG_OP = 'INSERT' THEN
      v_old_fb := NULL;
      v_old_ig := NULL;
    ELSE
      v_old_fb := NULLIF(OLD.facebook_page_id, '');
      v_old_ig := NULLIF(OLD.instagram_business_account_id, '');
    END IF;
    v_new_fb := NULLIF(NEW.facebook_page_id, '');
    v_new_ig := NULLIF(NEW.instagram_business_account_id, '');

    IF v_old_fb IS DISTINCT FROM v_new_fb THEN
      INSERT INTO public.shop_channel_events (
        shop_id, platform, action,
        old_account_id, new_account_id, old_account_name, new_account_name,
        source, actor_user_id, related_shop_id, db_role
      ) VALUES (
        NEW.id, 'facebook',
        CASE WHEN v_old_fb IS NULL THEN 'connected'
             WHEN v_new_fb IS NULL THEN 'disconnected'
             ELSE 'changed' END,
        v_old_fb, v_new_fb,
        CASE WHEN TG_OP = 'UPDATE' THEN OLD.facebook_page_name END,
        NEW.facebook_page_name,
        v_source, v_actor, v_related, current_user
      );
    END IF;

    IF v_old_ig IS DISTINCT FROM v_new_ig THEN
      INSERT INTO public.shop_channel_events (
        shop_id, platform, action,
        old_account_id, new_account_id, old_account_name, new_account_name,
        source, actor_user_id, related_shop_id, db_role
      ) VALUES (
        NEW.id, 'instagram',
        CASE WHEN v_old_ig IS NULL THEN 'connected'
             WHEN v_new_ig IS NULL THEN 'disconnected'
             ELSE 'changed' END,
        v_old_ig, v_new_ig,
        CASE WHEN TG_OP = 'UPDATE' THEN OLD.instagram_username END,
        NEW.instagram_username,
        v_source, v_actor, v_related, current_user
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Лог бичихгүй байсан ч дэлгүүрийн UPDATE-ийг хэзээ ч бүү зогсоо.
    RAISE WARNING 'log_shop_channel_change failed for shop %: %', NEW.id, SQLERRM;
  END;

  RETURN NEW;
END;
$$;

-- UPDATE: BEFORE (context-ийг NEW-ээс цэвэрлэхийн тулд).
DROP TRIGGER IF EXISTS shops_channel_change_before_update ON public.shops;
CREATE TRIGGER shops_channel_change_before_update
  BEFORE UPDATE ON public.shops
  FOR EACH ROW
  WHEN (
    OLD.facebook_page_id IS DISTINCT FROM NEW.facebook_page_id
    OR OLD.instagram_business_account_id IS DISTINCT FROM NEW.instagram_business_account_id
    OR NEW.channel_change_context IS NOT NULL
  )
  EXECUTE FUNCTION public.log_shop_channel_change();

-- INSERT: AFTER (FK shop_channel_events.shop_id → shops мөр байх ёстой).
DROP TRIGGER IF EXISTS shops_channel_change_after_insert ON public.shops;
CREATE TRIGGER shops_channel_change_after_insert
  AFTER INSERT ON public.shops
  FOR EACH ROW
  WHEN (NEW.facebook_page_id IS NOT NULL OR NEW.instagram_business_account_id IS NOT NULL)
  EXECUTE FUNCTION public.log_shop_channel_change();

-- ── RLS (shop team read-only) ───────────────────────────────────────
-- shops.user_id нь TEXT тул auth.uid()::text (20260617000000_salon_staff.sql-ийн хэв маяг)
ALTER TABLE public.shop_channel_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shop team reads own channel events" ON public.shop_channel_events;
CREATE POLICY "Shop team reads own channel events"
  ON public.shop_channel_events FOR SELECT
  USING (
    shop_id IN (SELECT id FROM public.shops WHERE user_id = auth.uid()::text)
    OR shop_id IN (SELECT shop_id FROM public.shop_members WHERE user_id = auth.uid() AND status = 'active')
  );

-- Verify after applying:
--   UPDATE public.shops SET channel_change_context = '{"source":"test"}' WHERE id = '<shop>';
--   SELECT channel_change_context FROM public.shops WHERE id = '<shop>';  -- → NULL
--   -- page ID-г өөрчлөхөд: SELECT * FROM public.shop_channel_events WHERE shop_id = '<shop>';


-- ████████████████████████  B. 2026-11-29 (шинэ)  ████████████████████████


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
