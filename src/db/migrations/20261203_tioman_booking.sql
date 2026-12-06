BEGIN;

CREATE TABLE public.tioman_instructors (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT tioman_instructor_name CHECK (btrim(name) <> ''),
  is_iris boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX tioman_single_iris ON public.tioman_instructors(is_iris) WHERE is_iris;
INSERT INTO public.tioman_instructors (id,name,is_iris)
VALUES ('3149ed15-1a07-43bd-8667-762836934d60','Iris',true);

CREATE TABLE public.tioman_activities (
  id text PRIMARY KEY,
  kind text NOT NULL CONSTRAINT tioman_activity_kind CHECK (kind IN ('open_water','advanced_open_water','refresher','fun_dive','other_course')),
  instructor_id text NOT NULL REFERENCES public.tioman_instructors(id),
  shop text NOT NULL,
  start_day date NOT NULL,
  end_day date NOT NULL,
  instructor_confirmed_by text REFERENCES public.users(id),
  instructor_confirmed_at timestamptz,
  shop_confirmed_by text REFERENCES public.users(id),
  shop_confirmed_at timestamptz,
  private_group boolean NOT NULL DEFAULT true,
  capacity integer NOT NULL,
  course_tiers_minor json,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT tioman_activity_tiers CHECK (course_tiers_minor IS NULL OR (
      jsonb_typeof(course_tiers_minor::jsonb) = 'object'
      AND course_tiers_minor::jsonb ?& ARRAY['1','2','3','4']
      AND course_tiers_minor::jsonb - ARRAY['1','2','3','4'] = '{}'::jsonb
      AND NOT jsonb_path_exists(course_tiers_minor::jsonb, '$.* ? (@.type() != "number" || @ < 1 || @ > 2147483647 || @ != @.floor())'))),
  CONSTRAINT tioman_activity_dates CHECK (end_day >= start_day),
  CONSTRAINT tioman_activity_details CHECK (btrim(shop) <> '' AND capacity > 0 AND version > 0),
  CONSTRAINT tioman_activity_confirmations CHECK (
    (shop_confirmed_by IS NULL) = (shop_confirmed_at IS NULL) AND
    (instructor_confirmed_by IS NULL) = (instructor_confirmed_at IS NULL))
);
CREATE INDEX tioman_activity_calendar ON public.tioman_activities(instructor_id,start_day,end_day);

CREATE TABLE public.tioman_parties (
  id text PRIMARY KEY,
  activity_id text NOT NULL REFERENCES public.tioman_activities(id),
  source_inquiry_id text UNIQUE REFERENCES public.inquiries(id),
  organiser_name text NOT NULL,
  organiser_email text,
  organiser_phone text,
  intake_channel text NOT NULL CONSTRAINT tioman_party_intake CHECK (intake_channel IN ('website','whatsapp','walk_in','returning','other')),
  hold_status text NOT NULL DEFAULT 'quoted',
  shop_hold_granted boolean NOT NULL DEFAULT false,
  hold_deadline date,
  version integer NOT NULL DEFAULT 1 CONSTRAINT tioman_party_version CHECK (version > 0),
  CONSTRAINT tioman_party_contact CHECK (btrim(organiser_name) <> '' AND coalesce(nullif(btrim(organiser_email),''),nullif(btrim(organiser_phone),'')) IS NOT NULL),
  CONSTRAINT tioman_party_hold CHECK (hold_status IN ('quoted','held','released') AND (hold_status <> 'held' OR (shop_hold_granted AND hold_deadline IS NOT NULL)))
);
CREATE UNIQUE INDEX tioman_party_activity ON public.tioman_parties(id,activity_id);
CREATE INDEX tioman_party_by_activity ON public.tioman_parties(activity_id);

CREATE TABLE public.tioman_participants (
  id text PRIMARY KEY, activity_id text NOT NULL, party_id text NOT NULL, name text NOT NULL, email text,
  quote_currency text NOT NULL DEFAULT 'MYR', price_minor integer NOT NULL, deposit_minor integer NOT NULL,
  CONSTRAINT tioman_participant_party FOREIGN KEY(party_id,activity_id) REFERENCES public.tioman_parties(id,activity_id),
  CONSTRAINT tioman_participant_quote CHECK (btrim(name) <> '' AND quote_currency='MYR' AND price_minor>0 AND deposit_minor BETWEEN 0 AND price_minor)
);
CREATE UNIQUE INDEX tioman_participant_activity ON public.tioman_participants(id,activity_id);
CREATE INDEX tioman_participant_by_party ON public.tioman_participants(party_id);

CREATE TABLE public.tioman_mutations (
  key text PRIMARY KEY, fingerprint text NOT NULL, activity_id text NOT NULL, party_id text NOT NULL, version integer NOT NULL,
  CONSTRAINT tioman_mutation_party FOREIGN KEY(party_id,activity_id) REFERENCES public.tioman_parties(id,activity_id),
  CONSTRAINT tioman_mutation_input CHECK (btrim(key) <> '' AND btrim(fingerprint) <> '' AND version>0)
);

COMMIT;
