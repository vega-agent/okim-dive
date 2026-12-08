BEGIN;

CREATE TABLE public.tioman_rosters (
  id text PRIMARY KEY,
  activity_id text NOT NULL REFERENCES public.tioman_activities(id),
  link_id text UNIQUE
);
CREATE UNIQUE INDEX tioman_roster_activity ON public.tioman_rosters(id, activity_id);

ALTER TABLE public.tioman_parties ADD COLUMN roster_id text;
ALTER TABLE public.tioman_parties ADD CONSTRAINT tioman_party_roster
  FOREIGN KEY (roster_id, activity_id) REFERENCES public.tioman_rosters(id, activity_id);
CREATE INDEX tioman_parties_by_roster ON public.tioman_parties(roster_id);

CREATE TABLE public.tioman_roster_places (
  id text PRIMARY KEY,
  party_id text NOT NULL REFERENCES public.tioman_parties(id),
  allocation_order bigserial NOT NULL UNIQUE,
  name text,
  email text,
  price_minor integer NOT NULL,
  deposit_minor integer NOT NULL,
  CONSTRAINT tioman_roster_place_quote CHECK (price_minor > 0 AND deposit_minor BETWEEN 0 AND price_minor)
);
CREATE INDEX tioman_roster_places_by_party ON public.tioman_roster_places(party_id);

COMMIT;
