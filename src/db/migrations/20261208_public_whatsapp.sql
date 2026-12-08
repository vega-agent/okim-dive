-- Approved public enquiry number. Preserve any later edit made in Portal Settings.
INSERT INTO public.settings (key, value)
VALUES ('public_whatsapp', '{"number":"+60194133122"}'::json)
ON CONFLICT (key) DO NOTHING;
