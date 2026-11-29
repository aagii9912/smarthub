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
