-- Live account updates for the app.
--
-- The caller ID's status changes on the server, when Twilio's webhook reports
-- that a verification call passed or failed, and the profile changes when a
-- number is saved. Publishing both tables to Supabase Realtime lets the app
-- hear about it straight away instead of waiting to be reopened.
--
-- Realtime applies the existing "read own" RLS policies, so each user is sent
-- changes to their own rows only. The app treats an event as a nudge to ask
-- the caller-id function again, not as data, so nothing new is exposed.

alter publication supabase_realtime add table public.user_caller_ids, public.profiles;
