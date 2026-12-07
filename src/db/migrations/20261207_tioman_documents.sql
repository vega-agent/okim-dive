BEGIN;
-- Existing events keep their original documents and acquire no forwarding messages.
ALTER TABLE tioman_refunds
  ADD COLUMN document_snapshot jsonb,
  ADD COLUMN document_user_id text REFERENCES users;
ALTER TABLE tioman_outcomes
  ADD COLUMN document_snapshot jsonb,
  ADD COLUMN document_user_id text REFERENCES users,
  ADD CONSTRAINT tioman_invoice_on_completion CHECK (document_snapshot IS NULL OR outcome = 'complete');
CREATE INDEX tioman_refund_document_owner ON tioman_refunds(document_user_id);
CREATE INDEX tioman_invoice_document_owner ON tioman_outcomes(document_user_id);
CREATE INDEX tioman_transfer_document_owner ON tioman_transfers(payer_user_id);
CREATE TABLE tioman_document_mail (
  id text PRIMARY KEY,
  activity_id text NOT NULL REFERENCES tioman_activities,
  recipient text,
  sender text,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CONSTRAINT tioman_document_mail_status CHECK (status IN ('pending','sending','suppressed','accepted','failed','uncertain','review')),
  first_attempt_at timestamptz,
  attempted_at timestamptz
);
CREATE INDEX tioman_mail_activity ON tioman_document_mail(activity_id);
COMMIT;
