-- Jornadas de reparto: apertura/cierre, GPS y consulta histórica.
create table if not exists public.courier_shifts (
  id uuid primary key default gen_random_uuid(),
  driver_id text not null references public.drivers(id) on delete cascade,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  start_latitude double precision,
  start_longitude double precision,
  end_latitude double precision,
  end_longitude double precision,
  note text not null default ''
);

create unique index if not exists courier_one_open_shift_per_driver_idx
  on public.courier_shifts(driver_id) where ended_at is null;

alter table public.delivery_events
  add column if not exists shift_id uuid references public.courier_shifts(id) on delete set null;
alter table public.courier_shifts enable row level security;
grant select on public.courier_shifts to authenticated;

drop policy if exists "admin or assigned courier reads shifts" on public.courier_shifts;
create policy "admin or assigned courier reads shifts" on public.courier_shifts
  for select to authenticated using (
    (select public.current_app_role()) = 'admin'
    or driver_id = (select public.current_driver_id())
  );

create or replace function public.start_courier_shift(
  p_lat double precision default null,
  p_lon double precision default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_driver_id text := public.current_driver_id();
  v_shift_id uuid;
begin
  if public.current_app_role() <> 'courier' or v_driver_id is null then
    raise exception 'Cuenta de repartidor no vinculada';
  end if;

  select s.id into v_shift_id
  from public.courier_shifts s
  where s.driver_id = v_driver_id and s.ended_at is null
  limit 1;
  if v_shift_id is not null then return v_shift_id; end if;

  insert into public.courier_shifts (driver_id, start_latitude, start_longitude)
  values (v_driver_id, p_lat, p_lon)
  returning id into v_shift_id;
  return v_shift_id;
end;
$$;
revoke all on function public.start_courier_shift(double precision, double precision) from public, anon;
grant execute on function public.start_courier_shift(double precision, double precision) to authenticated;

create or replace function public.end_courier_shift(
  p_lat double precision default null,
  p_lon double precision default null
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_driver_id text := public.current_driver_id();
begin
  if public.current_app_role() <> 'courier' or v_driver_id is null then
    raise exception 'Cuenta de repartidor no vinculada';
  end if;

  update public.courier_shifts
  set ended_at = now(), end_latitude = p_lat, end_longitude = p_lon
  where driver_id = v_driver_id and ended_at is null;
  if not found then raise exception 'No hay una jornada abierta para cerrar'; end if;
end;
$$;
revoke all on function public.end_courier_shift(double precision, double precision) from public, anon;
grant execute on function public.end_courier_shift(double precision, double precision) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'courier_shifts'
    ) then
    alter publication supabase_realtime add table public.courier_shifts;
  end if;
end;
$$;
