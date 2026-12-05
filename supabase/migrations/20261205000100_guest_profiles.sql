-- A profile for every user from their first launch, named guest1, guest2, …
--
-- The app signs in anonymously the first time it talks to the server, which
-- creates a row in auth.users. A trigger on that insert creates the user's
-- profile straight away, before any phone number is saved, and the profile's
-- name comes from a sequence so each new user gets the next number.
--
-- Numbers are never reused: a deleted account (its profile goes with the auth
-- user) leaves a gap, and its next sign-in is a new guest with a new number.
-- A sequence can also skip a number if a sign-up's transaction rolls back.

create sequence public.profile_guest_number as bigint start with 1;

alter table public.profiles add column display_name text;

-- Users who signed in before this migration and never saved a number have no
-- profile yet: give them one, dated from their sign-up so they number in order.
insert into public.profiles (id, created_at, updated_at)
select u.id, u.created_at, u.created_at
from auth.users u
where not exists (select 1 from public.profiles p where p.id = u.id);

-- Number every existing profile by sign-up order, then carry on from there.
with ordered as (
  select id, row_number() over (order by created_at, id) as n
  from public.profiles
)
update public.profiles p
set display_name = 'guest' || o.n
from ordered o
where o.id = p.id;

select setval(
  'public.profile_guest_number',
  greatest((select count(*) from public.profiles), 1),
  (select count(*) from public.profiles) > 0
);

-- Any insert that doesn't name the profile takes the next guest name.
alter table public.profiles
  alter column display_name set default ('guest' || nextval('public.profile_guest_number')),
  alter column display_name set not null,
  add constraint profiles_display_name_key unique (display_name);

-- The sequence belongs to the column: dropping one drops the other.
alter sequence public.profile_guest_number owned by public.profiles.display_name;

-- Creates the profile when the auth user is created. Runs as the owner
-- because the signing-up user can't write to profiles (writes are
-- service-role only). An empty search_path keeps it from resolving names
-- through anything a caller could change.
create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id)
  on conflict (id) do nothing;
  return new;
end;
$$;

-- Only the trigger calls it.
revoke execute on function public.create_profile_for_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();
