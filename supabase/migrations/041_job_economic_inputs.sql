-- Calculator inputs only. Job revenue, cost entries, and payments remain authoritative.
-- Leave existing cost labels intact; null denotes a row predating explicit categories.
alter table public.consumables_used
  add column if not exists cost_category text
  check (cost_category in ('materials', 'fuel', 'rentals', 'xactimate', 'other'));

create table if not exists public.job_economic_inputs (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  owner_hours_hundredths integer not null default 0 check (owner_hours_hundredths between 0 and 99999999),
  owner_rate_cents integer not null default 0 check (owner_rate_cents between 0 and 99999999),
  referral_cents integer not null default 0 check (referral_cents between 0 and 99999999),
  overhead_cents integer check (overhead_cents between 0 and 99999999),
  rentals_cents integer not null default 0 check (rentals_cents between 0 and 99999999),
  materials_cents integer not null default 0 check (materials_cents between 0 and 99999999),
  xactimate_cents integer not null default 0 check (xactimate_cents between 0 and 99999999),
  fuel_cents integer not null default 0 check (fuel_cents between 0 and 99999999),
  other_cents integer not null default 0 check (other_cents between 0 and 99999999)
);

alter table public.job_economic_inputs enable row level security;
revoke all on public.job_economic_inputs from public, anon, authenticated, service_role;
grant select, insert, update on public.job_economic_inputs to authenticated;
grant select on public.job_economic_inputs to service_role; -- Backup reader only.

drop policy if exists "economic inputs read" on public.job_economic_inputs;
create policy "economic inputs read" on public.job_economic_inputs for select to authenticated
  using ((select public.current_user_role()) in ('owner', 'manager'));

drop policy if exists "economic inputs insert" on public.job_economic_inputs;
create policy "economic inputs insert" on public.job_economic_inputs for insert to authenticated
  with check ((select public.current_user_role()) in ('owner', 'manager'));

drop policy if exists "economic inputs update" on public.job_economic_inputs;
create policy "economic inputs update" on public.job_economic_inputs for update to authenticated
  using ((select public.current_user_role()) in ('owner', 'manager'))
  with check ((select public.current_user_role()) in ('owner', 'manager'));
