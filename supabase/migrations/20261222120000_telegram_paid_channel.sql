-- Telegram төлбөртэй суваг — дэлгүүр өөрийн бот, сувгаа холбож сарын эрх зарна.
-- Migration: 20261222120000_telegram_paid_channel.sql
--
-- Урсгал: бот → payments мөр (payment_type = 'telegram') + telegram_orders мөр →
-- QPay нэхэмжлэл → төлбөр 'paid' болох → trigger эрхийг сунгана.
--
-- ⚠️ Эрхийг яагаад trigger нээдэг вэ: payments мөрийг 'paid' болгодог зам олон
-- (QPay webhook, /pay хуудасны poll, check-payments cron, гараар шалгах). Аль нь
-- ч түрүүлсэн эрх нь төлбөртэйгээ НЭГ transaction-д, яг НЭГ удаа нээгдэнэ.
-- Линк илгээх нь сүлжээний ажил тул апп хийнэ (src/lib/telegram/payments.ts).
--
-- ⚠️ telegram_bots.bot_token нь нууц. Эдгээр хүснэгтэд client policy байхгүй:
-- зөвхөн service role (API маршрут) уншиж бичнэ. Эрхийн хяналт app-layer дээр.
-- Idempotent.

-- ── 1. Хүснэгтүүд ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.telegram_bots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL UNIQUE REFERENCES public.shops(id) ON DELETE CASCADE,
  bot_id BIGINT NOT NULL UNIQUE,
  bot_username TEXT NOT NULL,
  bot_token TEXT NOT NULL,
  -- setWebhook-ийн secret_token. Telegram мэдэгдэл бүрдээ буцааж явуулна.
  webhook_secret TEXT NOT NULL,
  -- Ботыг удирдах хүн. owner_link_code бүхий линкээр нэг удаа холбогдоно.
  owner_telegram_id BIGINT,
  owner_name TEXT,
  owner_link_code TEXT,
  private_channel_id BIGINT,
  private_channel_title TEXT,
  private_invite_link TEXT,
  public_channel_id BIGINT,
  public_channel_title TEXT,
  public_channel_username TEXT,
  course_name TEXT,
  price INTEGER CHECK (price > 0),
  period_days INTEGER NOT NULL DEFAULT 30 CHECK (period_days BETWEEN 1 AND 366),
  support_username TEXT,
  is_selling BOOLEAN NOT NULL DEFAULT false,
  last_error TEXT,
  last_error_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.telegram_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  telegram_user_id BIGINT NOT NULL,
  username TEXT,
  first_name TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  -- 'expired' = хугацаа дууссан БА сувгаас хасагдсан
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired')),
  reminded_days INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, telegram_user_id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_subscriptions_expiry
  ON public.telegram_subscriptions (shop_id, status, expires_at);

CREATE TABLE IF NOT EXISTS public.telegram_orders (
  payment_id UUID PRIMARY KEY REFERENCES public.payments(id) ON DELETE CASCADE,
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  telegram_user_id BIGINT NOT NULL,
  username TEXT,
  first_name TEXT,
  days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 366),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Зөвхөн trigger бичнэ. Бөглөгдсөн бол энэ төлбөрөөр дахин эрх нээхгүй.
  activated_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  -- Линк илгээх ажлыг хэн нэг нь авсан цаг. Дундуур нь тасарвал cron дахин авна.
  delivery_claimed_at TIMESTAMPTZ NOT NULL DEFAULT 'epoch',
  last_check_at TIMESTAMPTZ NOT NULL DEFAULT 'epoch'
);

CREATE INDEX IF NOT EXISTS idx_telegram_orders_user
  ON public.telegram_orders (shop_id, telegram_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_telegram_orders_undelivered
  ON public.telegram_orders (shop_id)
  WHERE activated_at IS NOT NULL AND delivered_at IS NULL;

CREATE TABLE IF NOT EXISTS public.telegram_lessons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  title TEXT,
  description TEXT,
  custom_caption BOOLEAN NOT NULL DEFAULT false,
  -- Видео Telegram дээрээ үлдэнэ. Бот энэ мессежийг сувагт хуулж нийтэлнэ.
  source_chat_id BIGINT NOT NULL,
  source_message_id BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'scheduled', 'publishing', 'published', 'cancelled')),
  publish_at TIMESTAMPTZ,
  claimed_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Telegram нэг мэдэгдлийг давтан явуулахад хичээл давхардахгүй.
  UNIQUE (shop_id, source_chat_id, source_message_id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_lessons_shop
  ON public.telegram_lessons (shop_id, status, publish_at);

-- ── 2. payments.payment_type = 'telegram' ───────────────────────────
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%payment_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.payments DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_payment_type_check
  CHECK (payment_type IN ('order', 'subscription', 'telegram'));

COMMENT ON COLUMN public.payments.payment_type IS
  'order = shop order, subscription = Syncly plan payment, telegram = Telegram channel access (see telegram_orders)';

-- ── 3. Эрх сунгах ───────────────────────────────────────────────────
-- Идэвхтэй эрх дээр нэмж, дууссан бол одооноос эхлүүлнэ.
CREATE OR REPLACE FUNCTION public.telegram_extend_subscription(
  p_shop_id UUID,
  p_user_id BIGINT,
  p_days INTEGER,
  p_username TEXT DEFAULT NULL,
  p_first_name TEXT DEFAULT NULL
)
RETURNS TIMESTAMPTZ
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  INSERT INTO public.telegram_subscriptions AS s
    (shop_id, telegram_user_id, username, first_name, expires_at)
  VALUES
    (p_shop_id, p_user_id, p_username, p_first_name, now() + make_interval(days => p_days))
  ON CONFLICT (shop_id, telegram_user_id) DO UPDATE SET
    expires_at = GREATEST(now(), s.expires_at) + make_interval(days => p_days),
    status = 'active',
    reminded_days = NULL,
    username = COALESCE(EXCLUDED.username, s.username),
    first_name = COALESCE(EXCLUDED.first_name, s.first_name)
  RETURNING expires_at;
$$;

CREATE OR REPLACE FUNCTION public.telegram_activate_paid_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  o public.telegram_orders%ROWTYPE;
BEGIN
  UPDATE public.telegram_orders
    SET activated_at = now()
    WHERE payment_id = NEW.id AND activated_at IS NULL
    RETURNING * INTO o;

  IF FOUND THEN
    PERFORM public.telegram_extend_subscription(
      o.shop_id, o.telegram_user_id, o.days, o.username, o.first_name
    );
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS payments_activate_telegram_order ON public.payments;
CREATE TRIGGER payments_activate_telegram_order
  AFTER UPDATE OF status ON public.payments
  FOR EACH ROW
  WHEN (
    NEW.payment_type = 'telegram'
    AND NEW.status = 'paid'
    AND OLD.status IS DISTINCT FROM NEW.status
  )
  EXECUTE FUNCTION public.telegram_activate_paid_order();

-- ── 4. Самбарын тоо ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.telegram_channel_stats(p_shop_id UUID, p_month_start TIMESTAMPTZ)
RETURNS TABLE (active_count BIGINT, expiring_count BIGINT, month_sales BIGINT, month_revenue NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    (SELECT count(*) FROM public.telegram_subscriptions
      WHERE shop_id = p_shop_id AND expires_at > now()),
    (SELECT count(*) FROM public.telegram_subscriptions
      WHERE shop_id = p_shop_id AND expires_at > now() AND expires_at <= now() + interval '7 days'),
    count(*),
    COALESCE(sum(amount), 0)
  FROM public.payments
  WHERE shop_id = p_shop_id
    AND payment_type = 'telegram'
    AND status = 'paid'
    AND paid_at >= p_month_start;
$$;

-- ── 5. Хандалт: зөвхөн service role ─────────────────────────────────
ALTER TABLE public.telegram_bots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_lessons ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.telegram_bots, public.telegram_subscriptions,
  public.telegram_orders, public.telegram_lessons FROM anon, authenticated;
GRANT ALL ON public.telegram_bots, public.telegram_subscriptions,
  public.telegram_orders, public.telegram_lessons TO service_role;

REVOKE ALL ON FUNCTION public.telegram_extend_subscription(UUID, BIGINT, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.telegram_channel_stats(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.telegram_activate_paid_order() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.telegram_extend_subscription(UUID, BIGINT, INTEGER, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.telegram_channel_stats(UUID, TIMESTAMPTZ) TO service_role;
