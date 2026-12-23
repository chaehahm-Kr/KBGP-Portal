-- 0208_ksn_trading_product_archive.sql
-- KSN-TRD-ARCH-001: Trading Product Archive and Restore
-- Additive, backward-compatible migration keeping Archive state strictly distinct
-- from operational status (trading_status) and Hub visibility (retailer_visibility).

-- 1. Add dedicated Trading Archive columns + optimistic concurrency version
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS trading_archived_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS trading_archived_by UUID DEFAULT NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS trading_archive_reason TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS trading_archive_version INTEGER NOT NULL DEFAULT 1;

COMMENT ON COLUMN public.products.trading_archived_at IS 'Trading Product 보관(Archive) 일시 (NULL이면 미보관, 운영 상태/노출 상태와 분리 관리)';
COMMENT ON COLUMN public.products.trading_archived_by IS 'Trading Product 보관 처리 관리자 user_id';
COMMENT ON COLUMN public.products.trading_archive_reason IS 'Trading Product 보관 사유';
COMMENT ON COLUMN public.products.trading_archive_version IS 'Trading Archive/Restore 동시성 제어(Optimistic Locking) 버전';

-- 2. Partial index for fast archived / active trading list queries
CREATE INDEX IF NOT EXISTS idx_products_trading_archived_at
  ON public.products (trading_archived_at)
  WHERE trading_archived_at IS NOT NULL;

-- 3. Update status/visibility sync trigger so archived products are ALWAYS forced hidden on Hub,
--    and restoring (setting trading_archived_at = NULL) NEVER auto-publishes or modifies prices.
CREATE OR REPLACE FUNCTION public.sync_product_trading_and_visibility()
RETURNS TRIGGER AS $$
BEGIN
  -- Default fallbacks
  IF NEW.trading_status IS NULL THEN
    NEW.trading_status := 'inactive';
  END IF;

  IF NEW.retailer_visibility IS NULL THEN
    NEW.retailer_visibility := 'hidden';
  END IF;

  -- 0. Archived products MUST NEVER be visible on Retailer Hub
  IF NEW.trading_archived_at IS NOT NULL THEN
    NEW.retailer_visibility := 'hidden';
    RETURN NEW;
  END IF;

  -- 1. Auto-activate trading_status when selection_status is/becomes 'SELECTED'
  --    (only if not archived)
  IF NEW.selection_status = 'SELECTED' AND NEW.trading_status = 'inactive' THEN
    NEW.trading_status := 'active';
  END IF;

  -- 2. Auto-enforce visibility rules:
  --    If product is inactive or historical, retailer_visibility MUST NOT be visible
  IF NEW.trading_status IN ('inactive', 'historical') AND NEW.retailer_visibility = 'visible' THEN
    NEW.retailer_visibility := 'hidden';
  END IF;

  -- 3. If product is unselected, retailer_visibility must also be hidden
  IF NEW.selection_status != 'SELECTED' AND NEW.retailer_visibility = 'visible' THEN
    NEW.retailer_visibility := 'hidden';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_sync_product_trading_and_visibility ON public.products;

CREATE TRIGGER trigger_sync_product_trading_and_visibility
  BEFORE INSERT OR UPDATE OF selection_status, trading_status, retailer_visibility, trading_archived_at
  ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_product_trading_and_visibility();

-- 4. Update compatibility constraint to enforce archived products cannot be visible on Hub
ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS check_products_trading_visibility_compat;

ALTER TABLE public.products
  ADD CONSTRAINT check_products_trading_visibility_compat
  CHECK (
    retailer_visibility = 'hidden'
    OR (
      retailer_visibility = 'visible'
      AND trading_status = 'active'
      AND selection_status = 'SELECTED'
      AND trading_archived_at IS NULL
    )
  );

-- 5. Harden trading_product_history SELECT RLS to active staff_members only (preserve service_role access)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'trading_product_history'
  ) THEN
    ALTER TABLE public.trading_product_history ENABLE ROW LEVEL SECURITY;

    DROP POLICY IF EXISTS "Staff can view trading product history" ON public.trading_product_history;
    CREATE POLICY "Staff can view trading product history"
      ON public.trading_product_history
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.staff_members sm
          WHERE sm.id = auth.uid()
            AND sm.status = 'active'
        )
      );
  END IF;
END $$;
