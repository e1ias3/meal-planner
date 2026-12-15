-- Household Meals: shared storage for one household.
-- Everyone in the household signs in with their own email; their rows are
-- only readable and writable by members of the same household (row level security).

create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Our household' check (char_length(name) <= 80),
  invite_code text not null unique default substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.household_members (
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
create index if not exists household_members_user_idx on public.household_members (user_id);

-- One row per app item (a pantry item, a recipe, a planned meal...). Deletes are
-- soft (deleted = true) so other phones hear about them through realtime.
create table if not exists public.docs (
  household_id uuid not null references public.households (id) on delete cascade,
  coll text not null check (coll ~ '^[a-z_]{1,32}$'),
  id text not null check (char_length(id) between 1 and 180),
  data jsonb check (data is null or pg_column_size(data) < 250000),
  deleted boolean not null default false,
  writer text check (writer is null or char_length(writer) <= 64),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (household_id, coll, id)
);

-- Photo-reading calls per person per day, so a lost phone or a bug can't run up the bill.
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  calls int not null default 0,
  primary key (user_id, day)
);

create or replace function public.is_member(h uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.household_id = h and m.user_id = auth.uid()
  );
$$;

alter table public.households enable row level security;
alter table public.household_members enable row level security;
alter table public.docs enable row level security;
alter table public.ai_usage enable row level security;

drop policy if exists "members read their household" on public.households;
create policy "members read their household" on public.households
  for select to authenticated using (public.is_member(id));

drop policy if exists "members see each other" on public.household_members;
create policy "members see each other" on public.household_members
  for select to authenticated using (public.is_member(household_id));

drop policy if exists "members can leave" on public.household_members;
create policy "members can leave" on public.household_members
  for delete to authenticated using (user_id = auth.uid() and role <> 'owner');

drop policy if exists "members read docs" on public.docs;
create policy "members read docs" on public.docs
  for select to authenticated using (public.is_member(household_id));

drop policy if exists "members add docs" on public.docs;
create policy "members add docs" on public.docs
  for insert to authenticated with check (public.is_member(household_id));

drop policy if exists "members change docs" on public.docs;
create policy "members change docs" on public.docs
  for update to authenticated using (public.is_member(household_id)) with check (public.is_member(household_id));

drop policy if exists "members remove docs" on public.docs;
create policy "members remove docs" on public.docs
  for delete to authenticated using (public.is_member(household_id));

-- ai_usage has no policies: only the server function (service role) touches it.

revoke all on public.households, public.household_members, public.docs, public.ai_usage from anon;
grant select on public.households, public.household_members to authenticated;
grant delete on public.household_members to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
revoke all on public.ai_usage from authenticated;

-- The first person to sign in starts the household. After that, people join by invite code only,
-- so a stranger who finds the site can't make their own household and use the photo reader.
create or replace function public.create_household(p_name text default 'Our household')
returns public.households language plpgsql security definer set search_path = '' as $$
declare
  h public.households;
  em text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into h from public.households hh
    where exists (select 1 from public.household_members m where m.household_id = hh.id and m.user_id = auth.uid())
    limit 1;
  if found then return h; end if;
  if exists (select 1 from public.households) then
    raise exception 'household_exists' using errcode = 'P0001',
      hint = 'Ask someone in the household for the invite link.';
  end if;
  select u.email into em from auth.users u where u.id = auth.uid();
  insert into public.households (name, created_by)
    values (coalesce(nullif(trim(p_name), ''), 'Our household'), auth.uid())
    returning * into h;
  insert into public.household_members (household_id, user_id, email, role)
    values (h.id, auth.uid(), em, 'owner');
  return h;
end $$;

create or replace function public.join_household(p_code text)
returns public.households language plpgsql security definer set search_path = '' as $$
declare
  h public.households;
  em text;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select * into h from public.households where invite_code = trim(p_code);
  if not found then raise exception 'bad_invite' using errcode = 'P0001'; end if;
  select u.email into em from auth.users u where u.id = auth.uid();
  insert into public.household_members (household_id, user_id, email, role)
    values (h.id, auth.uid(), em, 'member')
    on conflict (household_id, user_id) do nothing;
  return h;
end $$;

-- Owner can replace the invite code if a link got shared too widely.
create or replace function public.new_invite_code(p_household uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare c text := substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
begin
  update public.households h set invite_code = c
    where h.id = p_household
      and exists (select 1 from public.household_members m where m.household_id = h.id and m.user_id = auth.uid() and m.role = 'owner');
  if not found then raise exception 'not_owner' using errcode = '42501'; end if;
  return c;
end $$;

-- Counts one photo-reading call; returns false once the person's daily limit is used.
create or replace function public.bump_ai_usage(p_user uuid, p_limit int)
returns boolean language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.ai_usage as a (user_id, day, calls) values (p_user, current_date, 1)
    on conflict (user_id, day) do update set calls = a.calls + 1
    returning calls into n;
  return n <= p_limit;
end $$;

revoke all on function public.create_household(text), public.join_household(text), public.new_invite_code(uuid), public.bump_ai_usage(uuid, int), public.is_member(uuid) from public, anon;
grant execute on function public.create_household(text), public.join_household(text), public.new_invite_code(uuid), public.is_member(uuid) to authenticated;
revoke execute on function public.bump_ai_usage(uuid, int) from authenticated;
grant execute on function public.bump_ai_usage(uuid, int) to service_role;

-- Live updates between phones.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'docs') then
    alter publication supabase_realtime add table public.docs;
  end if;
end $$;

-- Called by the weekly GitHub Action so the free project never counts as inactive.
create or replace function public.ping()
returns int language sql stable as $$ select 1 $$;
grant execute on function public.ping() to anon, authenticated;
