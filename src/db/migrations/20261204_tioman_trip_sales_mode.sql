-- Run the candidate inventory SELECT below read-only first. Classify only reviewed
-- identities. A number such as TRP-004 or the country Malaysia alone is not provenance.
-- For an ambiguous candidate, in the same SQL session BEFORE running this file:
-- CREATE TEMP TABLE tioman_sales_review (id text PRIMARY KEY, slug text NOT NULL, sales_mode text NOT NULL);
-- INSERT INTO tioman_sales_review VALUES ('<reviewed ID>', '<exact audited slug>', '<reviewed mode>');
-- A title can reference Tioman even on a legitimate overseas trip. Inspect the site
-- and source with Iris before choosing scheduled, on_demand or historical_demo.
-- SELECT id, slug, status, sample, location_key, dive_site_en, dive_site_zh, location_en, location_zh, title_en, title_zh
-- FROM trips WHERE concat_ws(' ', id, slug, location_key, dive_site_en, dive_site_zh, location_en, location_zh, title_en, title_zh)
--   ~* 'tioman|刁曼' OR status = 'on_request' ORDER BY id;
BEGIN;
ALTER TABLE trips ADD COLUMN sales_mode text;
CREATE TEMP TABLE IF NOT EXISTS tioman_sales_review (id text PRIMARY KEY, slug text NOT NULL, sales_mode text NOT NULL);

UPDATE trips SET sales_mode = 'on_demand'
WHERE id = 'TRP-001' AND slug = 'tioman-on-request';
UPDATE trips SET sales_mode = 'historical_demo'
WHERE sample AND ((id = 'TRP-004' AND slug = 'tioman-reef-weekend')
               OR (id = 'TRP-DEMO-01' AND slug = 'tioman-demo-past')
               OR (id IN ('TRP-REVIEW-HISTORY','TRP-REVIEW-TWO','TRP-REVIEW-ZERO') AND slug = lower(id)));

DO $$
DECLARE unresolved text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_temp.tioman_sales_review r LEFT JOIN trips t ON t.id=r.id AND t.slug=r.slug
             WHERE t.id IS NULL OR t.sales_mode IS NOT NULL OR r.sales_mode NOT IN ('scheduled','on_demand','historical_demo')) THEN
    RAISE EXCEPTION 'Invalid reviewed trip identity or sales mode';
  END IF;
  UPDATE trips t SET sales_mode=r.sales_mode FROM pg_temp.tioman_sales_review r WHERE t.id=r.id AND t.slug=r.slug;
  SELECT string_agg(id || ' (' || slug || ')', ', ' ORDER BY id) INTO unresolved FROM trips
    WHERE sales_mode IS NULL AND (status='on_request' OR concat_ws(' ',id,slug,location_key,dive_site_en,dive_site_zh,location_en,location_zh,title_en,title_zh) ~* 'tioman|刁曼');
  IF unresolved IS NOT NULL THEN
    RAISE EXCEPTION 'Explicit classification required for %', unresolved
      USING HINT='Review the candidate rows and supply their ID, exact slug and sales mode in the session temporary table tioman_sales_review before retrying.';
  END IF;
END $$;
UPDATE trips SET sales_mode='scheduled' WHERE sales_mode IS NULL;
ALTER TABLE trips ALTER COLUMN sales_mode SET DEFAULT 'scheduled', ALTER COLUMN sales_mode SET NOT NULL,
  ADD CONSTRAINT trips_sales_mode CHECK (sales_mode IN ('scheduled','on_demand','historical_demo'));
COMMIT;
