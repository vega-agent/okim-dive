BEGIN;

-- Auth.js updates emailVerified on repeat email sign-in. Keep the earliest
-- evidence we actually have for the current address, including existing users.
ALTER TABLE users ADD COLUMN first_email_verified_at timestamptz;
UPDATE users SET first_email_verified_at = "emailVerified" AT TIME ZONE 'UTC'
  WHERE "emailVerified" IS NOT NULL;
CREATE FUNCTION tioman_first_verification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."emailVerified" IS NULL THEN
    NEW.first_email_verified_at := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.first_email_verified_at := NEW."emailVerified" AT TIME ZONE 'UTC';
  ELSIF lower(btrim(OLD.email)) IS DISTINCT FROM lower(btrim(NEW.email)) THEN
    -- An address edit cannot carry forward proof of ownership of the old address.
    IF NEW."emailVerified" IS NOT DISTINCT FROM OLD."emailVerified" THEN
      NEW."emailVerified" := NULL;
      NEW.first_email_verified_at := NULL;
    ELSE
      NEW.first_email_verified_at := NEW."emailVerified" AT TIME ZONE 'UTC';
    END IF;
  ELSE
    NEW.first_email_verified_at := coalesce(OLD.first_email_verified_at, NEW."emailVerified" AT TIME ZONE 'UTC');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tioman_first_verification BEFORE INSERT OR UPDATE OF email, "emailVerified", first_email_verified_at ON users
  FOR EACH ROW EXECUTE FUNCTION tioman_first_verification();

CREATE TABLE tioman_entitlements (
  id text PRIMARY KEY,
  participant_id text NOT NULL UNIQUE REFERENCES tioman_participants,
  completed_at timestamptz NOT NULL,
  normalized_email text,
  claim_deadline timestamptz,
  rule_snapshot jsonb,
  basis jsonb NOT NULL,
  award_points integer NOT NULL CHECK (award_points >= 0),
  expires_at timestamptz,
  issued_customer_id text REFERENCES customers,
  issued_ledger_id text UNIQUE REFERENCES points_ledger,
  CHECK ((issued_customer_id IS NULL) = (issued_ledger_id IS NULL)),
  CHECK ((claim_deadline IS NULL) = (rule_snapshot IS NULL)
     AND (expires_at IS NULL) = (rule_snapshot IS NULL)
     AND (rule_snapshot IS NOT NULL OR (award_points = 0 AND issued_customer_id IS NULL))),
  CHECK (normalized_email IS NULL OR (normalized_email <> '' AND normalized_email = lower(btrim(normalized_email))))
);
CREATE INDEX tioman_pending_claim_email ON tioman_entitlements(normalized_email)
  WHERE issued_customer_id IS NULL AND claim_deadline IS NOT NULL;
CREATE INDEX tioman_issued_customer ON tioman_entitlements(issued_customer_id) WHERE issued_customer_id IS NOT NULL;
CREATE INDEX tioman_participant_email ON tioman_participants(activity_id, lower(btrim(email)));
CREATE INDEX tioman_customer_email ON customers(lower(btrim(email)));
CREATE INDEX tioman_verified_email ON users(lower(btrim(email)));

ALTER TABLE points_ledger ADD COLUMN tioman_entitlement_id text UNIQUE REFERENCES tioman_entitlements,
  ADD CONSTRAINT tioman_lot_origin CHECK (tioman_entitlement_id IS NULL OR
    (type = 'earned' AND booking_id IS NULL AND source_lot_id IS NULL AND points > 0));
COMMIT;
