-- ADK Trades: run once in a NEW Supabase project.
-- Public fields only. Sign-in email remains in Supabase Auth.
create table public.listings (
 owner_id uuid primary key references auth.users(id) on delete cascade,
 name text not null check (char_length(trim(name)) between 1 and 100),
 trade text not null check (trade in ('Handyman','Carpentry','Electrical','Plumbing','Heating & HVAC','Roofing','Painting','Landscaping','Snow removal','Excavation','Cleaning','Firewood & yard work','Other services')),
 area text not null check (area in ('All Essex County','Chesterfield','Crown Point','Elizabethtown','Essex','Jay','Keene','Lake Placid','Lewis','Minerva','Moriah','Newcomb','North Elba','North Hudson','Schroon','St. Armand','Ticonderoga','Westport','Willsboro','Wilmington')),
 description text not null check (char_length(trim(description)) between 1 and 600),
 phone text check (phone is null or phone ~ '^[+0-9(). -]{7,32}$'),
 public_email text check (public_email is null or (char_length(public_email)<=150 and public_email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')),
 license text not null check (license in ('Not licensed','Licensed (self-reported)','Not applicable')),
 insurance text not null check (insurance in ('Not insured','Insured (self-reported)')),
 availability text not null check (availability in ('Accepting work','Limited availability','Not currently available')),
 small_jobs boolean not null default false,
 expires_at timestamptz not null default (now()+interval '180 days'),
 updated_at timestamptz not null default now(),
 check (phone is not null or public_email is not null)
);
create table public.reports (
 id bigint generated always as identity primary key,
 listing_id uuid not null references public.listings(owner_id) on delete cascade,
 reporter_id uuid not null references auth.users(id) on delete cascade,
 reason text not null check (reason in ('Incorrect or outdated details','Spam or impersonation','Inappropriate content','Other concern')),
 detail text not null default '' check(char_length(detail)<=500),
 created_at timestamptz not null default now(),
 unique(listing_id,reporter_id)
);
-- Administrative blocks survive a provider deleting their listing.
create table public.blocked_providers (owner_id uuid primary key references auth.users(id) on delete cascade);
alter table public.listings enable row level security;
alter table public.reports enable row level security;
alter table public.blocked_providers enable row level security;
revoke all on public.blocked_providers from anon,authenticated;
create function public.is_blocked(provider uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.blocked_providers where owner_id=provider);
$$;
revoke all on function public.is_blocked(uuid) from public;
grant execute on function public.is_blocked(uuid) to anon,authenticated;
create function public.renew_listing() returns trigger language plpgsql set search_path='' as $$
begin new.expires_at=now()+interval '180 days'; new.updated_at=now(); return new; end;
$$;
create trigger renew_listing before insert or update on public.listings for each row execute function public.renew_listing();
create policy public_current on public.listings for select to anon,authenticated using (expires_at>now() and not public.is_blocked(owner_id));
create policy own_read on public.listings for select to authenticated using (owner_id=(select auth.uid()));
create policy own_insert on public.listings for insert to authenticated with check (owner_id=(select auth.uid()) and not public.is_blocked(owner_id));
create policy own_update on public.listings for update to authenticated using (owner_id=(select auth.uid()) and not public.is_blocked(owner_id)) with check (owner_id=(select auth.uid()) and not public.is_blocked(owner_id));
create policy own_delete on public.listings for delete to authenticated using (owner_id=(select auth.uid()));
create policy signed_in_report on public.reports for insert to authenticated with check (reporter_id=(select auth.uid()) and listing_id<>(select auth.uid()));
revoke all on public.listings from anon,authenticated;
grant select on public.listings to anon,authenticated;
grant insert,update,delete on public.listings to authenticated;
revoke all on public.reports from anon,authenticated;
grant insert(listing_id,reporter_id,reason,detail) on public.reports to authenticated;
grant usage on sequence public.reports_id_seq to authenticated;
create index listings_expiry_idx on public.listings(expires_at);
-- Before launch: configure Auth email delivery, CAPTCHA/rate limits and permitted
-- redirect URL; test sign-in, ownership restrictions, expiry and reports.
-- Reports are private and require occasional admin review; no automatic takedowns.
