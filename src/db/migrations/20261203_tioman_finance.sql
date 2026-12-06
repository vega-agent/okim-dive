BEGIN;

ALTER TABLE tioman_participants ADD COLUMN place_secured_at timestamptz;

ALTER TABLE tioman_participants ADD COLUMN deposit_qualified_at timestamptz, ADD COLUMN settled_once boolean NOT NULL DEFAULT false;

CREATE TABLE tioman_transfers (
  id text PRIMARY KEY,
  activity_id text NOT NULL REFERENCES tioman_activities,
  mutation_key text NOT NULL UNIQUE,
  fingerprint text NOT NULL,
  actor_id text NOT NULL REFERENCES users,
  payer_name text NOT NULL CHECK (btrim(payer_name) <> ''),
  payer_email text,
  payer_phone text,
  payer_user_id text REFERENCES users,
  bank_date date NOT NULL,
  reference text NOT NULL CHECK (btrim(reference) <> ''),
  total_minor integer NOT NULL CHECK (total_minor > 0),
  version integer NOT NULL CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, activity_id),
  CHECK (coalesce(nullif(btrim(payer_email),''),nullif(btrim(payer_phone),'')) IS NOT NULL)
);

CREATE TABLE tioman_allocations (
  id text PRIMARY KEY,
  transfer_id text NOT NULL,
  participant_id text NOT NULL,
  activity_id text NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  UNIQUE (transfer_id,participant_id),
  FOREIGN KEY (transfer_id,activity_id) REFERENCES tioman_transfers(id,activity_id),
  FOREIGN KEY (participant_id,activity_id) REFERENCES tioman_participants(id,activity_id)
);
CREATE INDEX tioman_allocations_participant ON tioman_allocations(participant_id);

CREATE TABLE tioman_receipts (
  id text PRIMARY KEY,
  transfer_id text NOT NULL UNIQUE REFERENCES tioman_transfers,
  snapshot jsonb NOT NULL
);
CREATE TABLE tioman_price_changes (
  id text PRIMARY KEY,
  participant_id text NOT NULL REFERENCES tioman_participants,
  old_fee_minor integer NOT NULL CHECK (old_fee_minor >= 0),
  new_fee_minor integer NOT NULL CHECK (new_fee_minor >= 0),
  old_deposit_minor integer NOT NULL CHECK (old_deposit_minor BETWEEN 0 AND old_fee_minor),
  new_deposit_minor integer NOT NULL CHECK (new_deposit_minor BETWEEN 0 AND new_fee_minor),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  actor_id text NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE tioman_refunds (
  id text PRIMARY KEY,
  mutation_key text NOT NULL UNIQUE,
  fingerprint text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  allocation_id text NOT NULL REFERENCES tioman_allocations,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  bank_date date NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  actor_id text NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tioman_refunds_allocation ON tioman_refunds(allocation_id);

CREATE FUNCTION tioman_cash_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Posted Tioman financial records are immutable' USING ERRCODE='23514';
END $$;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['tioman_transfers','tioman_allocations','tioman_receipts','tioman_price_changes','tioman_refunds'] LOOP
    EXECUTE format('CREATE TRIGGER tioman_cash_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION tioman_cash_immutable()',relation);
  END LOOP;
END $$;

-- Validate at commit so the transfer, allocations and receipt can be inserted together.
CREATE FUNCTION tioman_check_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE transfer_key text;
BEGIN
  IF TG_TABLE_NAME = 'tioman_transfers' THEN transfer_key := NEW.id;
  ELSE transfer_key := NEW.transfer_id; END IF;
  IF EXISTS (
    SELECT 1 FROM tioman_transfers t WHERE t.id=transfer_key AND (
      t.total_minor <> (SELECT coalesce(sum(amount_minor),0) FROM tioman_allocations WHERE transfer_id=t.id)
      OR NOT EXISTS (SELECT 1 FROM tioman_receipts WHERE transfer_id=t.id))
  ) THEN RAISE EXCEPTION 'Tioman transfer must reconcile with its allocations and receipt' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER tioman_transfer_reconciles AFTER INSERT ON tioman_transfers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tioman_check_transfer();
CREATE CONSTRAINT TRIGGER tioman_allocation_reconciles AFTER INSERT ON tioman_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tioman_check_transfer();

-- Individual delivery and cancellation decisions.
ALTER TABLE tioman_participants
  ADD COLUMN delivery_state text NOT NULL DEFAULT 'active' CHECK (delivery_state IN ('active','withdrawn','supplier_cancelled','reschedule_required','partial_delivered')),
  ADD COLUMN initial_deposit_minor integer CHECK (initial_deposit_minor >= 0),
  ADD COLUMN revised_value_minor integer CHECK (revised_value_minor >= 0);
CREATE TABLE tioman_decisions (
  id text PRIMARY KEY, participant_id text NOT NULL REFERENCES tioman_participants,
  actor_id text NOT NULL REFERENCES users, mutation_key text NOT NULL UNIQUE,
  fingerprint text NOT NULL, version integer NOT NULL CHECK(version > 0),
  snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER tioman_cash_immutable BEFORE UPDATE OR DELETE ON tioman_decisions
  FOR EACH ROW EXECUTE FUNCTION tioman_cash_immutable();
-- End individual delivery and cancellation decisions.
-- Individual attendance and completion.
ALTER TABLE tioman_participants
  ADD COLUMN attendance_state text NOT NULL DEFAULT 'pending' CHECK (attendance_state IN ('pending','needs_return','no_show','completed')),
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN completed_by text REFERENCES users,
  ADD CONSTRAINT tioman_completion_actor CHECK ((attendance_state='completed') = (completed_at IS NOT NULL)
     AND (completed_at IS NULL) = (completed_by IS NULL));
CREATE TABLE tioman_outcomes (
  id text PRIMARY KEY, activity_id text NOT NULL, participant_id text NOT NULL,
  actor_id text NOT NULL REFERENCES users, mutation_key text UNIQUE NOT NULL, fingerprint text NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('complete','no_show','needs_return','schedule_visit')),
  version integer NOT NULL CHECK(version>0), attendance_confirmed boolean NOT NULL,
  report_confirmed boolean NOT NULL, visit_delivered boolean NOT NULL, recorded_at timestamptz NOT NULL,
  FOREIGN KEY (participant_id,activity_id) REFERENCES tioman_participants(id,activity_id)
);
CREATE UNIQUE INDEX tioman_first_completion ON tioman_outcomes(participant_id) WHERE outcome='complete';
CREATE TRIGGER tioman_cash_immutable BEFORE UPDATE OR DELETE ON tioman_outcomes
  FOR EACH ROW EXECUTE FUNCTION tioman_cash_immutable();
CREATE FUNCTION tioman_protect_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.completed_at IS NOT NULL AND (NEW.completed_at,NEW.completed_by,NEW.attendance_state)
      IS DISTINCT FROM (OLD.completed_at,OLD.completed_by,OLD.attendance_state) THEN
    RAISE EXCEPTION 'Individual completion is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tioman_protect_completion BEFORE UPDATE ON tioman_participants
  FOR EACH ROW EXECUTE FUNCTION tioman_protect_completion();
-- End individual attendance and completion.
-- Individual follow-up visits reserve instructor time without moving the original class.
CREATE TABLE tioman_visits (
  id text PRIMARY KEY,
  activity_id text NOT NULL,
  participant_id text NOT NULL,
  instructor_id text NOT NULL REFERENCES tioman_instructors,
  shop text NOT NULL CHECK (btrim(shop) <> ''),
  start_day date NOT NULL,
  end_day date NOT NULL CHECK (end_day >= start_day),
  charge_minor integer NOT NULL CHECK (charge_minor >= 0),
  scheduled_by text NOT NULL REFERENCES users,
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  cancelled_at timestamptz,
  CHECK (delivered_at IS NULL OR cancelled_at IS NULL),
  FOREIGN KEY (participant_id, activity_id) REFERENCES tioman_participants(id,activity_id)
);
CREATE INDEX tioman_visit_calendar ON tioman_visits(instructor_id,start_day,end_day);
CREATE UNIQUE INDEX tioman_one_pending_visit ON tioman_visits(participant_id)
  WHERE delivered_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX tioman_visit_participant ON tioman_visits(participant_id);

COMMIT;
