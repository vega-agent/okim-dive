BEGIN;
CREATE TABLE registration_invitations (
  id text PRIMARY KEY,
  creator text NOT NULL REFERENCES users(id),
  operation_key text NOT NULL,
  target_email text CONSTRAINT registration_target CHECK (target_email IS NULL OR (target_email = lower(btrim(target_email)) AND target_email <> '')),
  cap integer NOT NULL CONSTRAINT registration_cap CHECK (cap > 0 AND (target_email IS NULL OR cap = 1)),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '168 hours'),
  closed_at timestamptz,
  predecessor text CONSTRAINT registration_invitations_predecessor_unique UNIQUE REFERENCES registration_invitations(id),
  CONSTRAINT registration_lifetime CHECK (expires_at - created_at = interval '168 hours')
);
CREATE UNIQUE INDEX registration_creator_operation ON registration_invitations(creator,operation_key);
CREATE TABLE registration_challenges (
  digest text PRIMARY KEY, invitation_id text NOT NULL REFERENCES registration_invitations(id),
  email text NOT NULL, preferred_name text NOT NULL, locale text NOT NULL CONSTRAINT registration_locale CHECK (locale IN ('en','zh')),
  destination text NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz,
  handoff_digest text CONSTRAINT registration_challenges_handoff_digest_unique UNIQUE
);
CREATE INDEX registration_challenge_expiry ON registration_challenges(expires_at);
CREATE TABLE registration_joins (
  invitation_id text NOT NULL REFERENCES registration_invitations(id),
  user_id text PRIMARY KEY REFERENCES users(id),
  customer_id text NOT NULL CONSTRAINT registration_joins_customer_id_unique UNIQUE REFERENCES customers(id),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX registration_joins_by_invitation ON registration_joins(invitation_id);
COMMIT;
