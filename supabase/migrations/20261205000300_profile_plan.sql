-- The user's plan on their profile, as RevenueCat last reported it.
--
-- Written only by the plan-sync function, which asks RevenueCat's API with
-- the project's secret key before saving: the app can't write profiles (no
-- update policy for authenticated users), so it can't give itself Pro.
--
-- profiles is already published to Supabase Realtime, so a change here
-- reaches the app straight away through the "read own profile" policy.

alter table public.profiles
  add column plan text not null default 'free' check (plan in ('free', 'pro')),
  -- When the plan last changed, not when it was last checked: plan-sync only
  -- writes when the answer differs, so routine checks don't send events.
  add column plan_updated_at timestamptz;
