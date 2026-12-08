BEGIN;
-- Only an eligible new completion creates an invitation; historical claims keep their original dates.
ALTER TABLE tioman_entitlements ADD COLUMN claim_invitation jsonb;
COMMIT;
