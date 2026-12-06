BEGIN;
ALTER TABLE bookings ALTER COLUMN customer_id DROP NOT NULL,
  ADD COLUMN guest_email text,
  ADD CONSTRAINT bookings_diver_identity CHECK (customer_id IS NOT NULL OR guest_email IS NOT NULL);
CREATE INDEX bookings_guest_email ON bookings(guest_email) WHERE guest_email IS NOT NULL;

CREATE TABLE overseas_guest_claims (
  booking_id text PRIMARY KEY REFERENCES bookings(id),
  deadline timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  points integer NOT NULL CHECK (points > 0),
  rm_amount numeric NOT NULL,
  rule_snapshot json NOT NULL
);

CREATE TABLE overseas_guest_mail (
  id text PRIMARY KEY,
  booking_id text NOT NULL REFERENCES bookings(id),
  kind text NOT NULL CHECK (kind IN ('receipt','invoice','invitation')),
  recipient text,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempt integer NOT NULL DEFAULT 0,
  attempted_at timestamptz
);
COMMIT;
