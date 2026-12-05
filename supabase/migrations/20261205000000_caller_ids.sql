-- Per-user caller IDs.
--
-- Each user (an anonymous Supabase user, one per install) has a profile phone
-- number. Once Twilio has verified it on the account, outgoing calls show it
-- as the caller ID instead of the shared Twilio number.
--
-- The app may read its own rows and nothing else. Every write goes through an
-- Edge Function using the service role, so a number can only become a caller
-- ID by passing Twilio's verification call.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  -- E.164, normalized on the server by the profile-phone function.
  phone_e164 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_phone_e164 check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$')
);

create table public.user_caller_ids (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  -- Unique: no two users can call out as the same number.
  phone_e164 text not null unique,
  -- Twilio's OutgoingCallerId SID (PN...), once verified.
  twilio_caller_id_sid text,
  status text not null default 'pending' check (status in ('pending', 'verified', 'failed')),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_caller_ids_phone_e164 check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$')
);

-- One row per verification started, for the 3-per-hour limit.
create table public.caller_id_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index caller_id_attempts_user_time on public.caller_id_attempts (user_id, created_at desc);

-- What Twilio reported for each outgoing leg: the caller ID used and the
-- SHAKEN/STIR attestation, for comparing pickup against the shared number.
create table public.call_attestations (
  call_sid text primary key,
  parent_call_sid text,
  user_id uuid references auth.users (id) on delete cascade,
  caller_id text,
  caller_id_kind text check (caller_id_kind in ('own', 'shared')),
  stir_status text,
  call_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index call_attestations_parent on public.call_attestations (parent_call_sid);

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger user_caller_ids_touch before update on public.user_caller_ids
  for each row execute function public.touch_updated_at();
create trigger call_attestations_touch before update on public.call_attestations
  for each row execute function public.touch_updated_at();

alter table public.profiles enable row level security;
alter table public.user_caller_ids enable row level security;
alter table public.caller_id_attempts enable row level security;
alter table public.call_attestations enable row level security;

-- Read-own only. No insert/update/delete policies: writes are service-role only.
create policy "read own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "read own caller id" on public.user_caller_ids
  for select to authenticated using (user_id = (select auth.uid()));
create policy "read own call attestations" on public.call_attestations
  for select to authenticated using (user_id = (select auth.uid()));
-- caller_id_attempts: no policies at all; only the service role touches it.
