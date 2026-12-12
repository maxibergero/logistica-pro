-- Estados, comprobantes e historial operativo del repartidor.
alter table public.packages
  drop constraint if exists packages_status_check;

alter table public.packages
  add constraint packages_status_check check (status in (
    'Pendiente', 'En reparto', 'Entregado', 'Ausente', 'Rechazado',
    'Domicilio cerrado', 'Destinatario ausente', 'Dirección incorrecta', 'Reprogramado'
  ));

alter table public.packages
  add column if not exists delivery_signature_path text,
  add column if not exists receiver_type text,
  add column if not exists receiver_name text,
  add column if not exists receiver_document text,
  add column if not exists proof_photo_path text,
  add column if not exists loaded_at timestamptz;

alter table public.drivers
  add column if not exists schedule text not null default '';

create table if not exists public.delivery_events (
  id bigint generated always as identity primary key,
  package_id text not null references public.packages(id) on delete cascade,
  driver_id text references public.drivers(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  status text not null,
  note text not null default '',
  occurred_at timestamptz not null default now(),
  latitude double precision,
  longitude double precision,
  receiver_type text,
  receiver_name text,
  receiver_document text,
  proof_photo_path text,
  signature_path text
);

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

create index if not exists delivery_events_package_time_idx
  on public.delivery_events(package_id, occurred_at desc);
create index if not exists delivery_events_driver_time_idx
  on public.delivery_events(driver_id, occurred_at desc);

alter table public.delivery_events enable row level security;
grant select on public.delivery_events to authenticated;
drop policy if exists "admin or assigned courier reads delivery history" on public.delivery_events;
create policy "admin or assigned courier reads delivery history" on public.delivery_events
  for select to authenticated using (
    (select public.current_app_role()) = 'admin'
    or driver_id = (select public.current_driver_id())
  );
alter table public.courier_shifts enable row level security;
grant select on public.courier_shifts to authenticated;
drop policy if exists "admin or assigned courier reads shifts" on public.courier_shifts;
create policy "admin or assigned courier reads shifts" on public.courier_shifts
  for select to authenticated using (
    (select public.current_app_role()) = 'admin'
    or driver_id = (select public.current_driver_id())
  );

create or replace function public.start_courier_shift(p_lat double precision default null, p_lon double precision default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_driver_id text := public.current_driver_id();
  v_shift_id uuid;
begin
  if public.current_app_role() <> 'courier' or v_driver_id is null then raise exception 'Cuenta de repartidor no vinculada'; end if;
  select s.id into v_shift_id from public.courier_shifts s where s.driver_id = v_driver_id and s.ended_at is null limit 1;
  if v_shift_id is not null then return v_shift_id; end if;
  insert into public.courier_shifts (driver_id, start_latitude, start_longitude)
  values (v_driver_id, p_lat, p_lon) returning id into v_shift_id;
  return v_shift_id;
end;
$$;
revoke all on function public.start_courier_shift(double precision, double precision) from public, anon;
grant execute on function public.start_courier_shift(double precision, double precision) to authenticated;

create or replace function public.end_courier_shift(p_lat double precision default null, p_lon double precision default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_driver_id text := public.current_driver_id();
begin
  if public.current_app_role() <> 'courier' or v_driver_id is null then raise exception 'Cuenta de repartidor no vinculada'; end if;
  update public.courier_shifts set ended_at = now(), end_latitude = p_lat, end_longitude = p_lon
  where driver_id = v_driver_id and ended_at is null;
  if not found then raise exception 'No hay una jornada abierta para cerrar'; end if;
end;
$$;
revoke all on function public.end_courier_shift(double precision, double precision) from public, anon;
grant execute on function public.end_courier_shift(double precision, double precision) to authenticated;


drop function if exists public.record_delivery_result(text, text, text, double precision, double precision, text, text, text, text);
drop function if exists public.record_delivery_result(text, text, text, double precision, double precision);
create or replace function public.record_delivery_result(
  p_package_id text,
  p_status text,
  p_note text default '',
  p_lat double precision default null,
  p_lon double precision default null,
  p_receiver_type text default null,
  p_receiver_name text default null,
  p_receiver_document text default null,
  p_proof_photo_path text default null,
  p_signature_path text default null
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role text := public.current_app_role();
  v_driver_id text := public.current_driver_id();
  v_package public.packages%rowtype;
  v_assigned_driver text;
  v_shift_id uuid;
begin
  if p_status not in ('Entregado', 'Domicilio cerrado', 'Destinatario ausente', 'Rechazado', 'Dirección incorrecta', 'Reprogramado') then
    raise exception 'Resultado de entrega no válido';
  end if;
  if p_status = 'Entregado' and (
    p_receiver_type not in ('Titular', 'Familiar', 'Vecino', 'Portero', 'Otro')
    or nullif(trim(p_receiver_name), '') is null or nullif(trim(p_receiver_document), '') is null
    or nullif(trim(p_proof_photo_path), '') is null or nullif(trim(p_signature_path), '') is null
    or split_part(p_proof_photo_path, '/', 1) <> p_package_id
    or split_part(p_signature_path, '/', 1) <> p_package_id
  ) then raise exception 'Para confirmar la entrega completá receptor, documento, foto y firma'; end if;

  if v_role = 'admin' then
    update public.packages p set status = p_status, delivery_attempted_at = now(), delivery_note = coalesce(p_note, ''),
      delivery_lat = p_lat, delivery_lon = p_lon,
      receiver_type = case when p_status = 'Entregado' then p_receiver_type end,
      receiver_name = case when p_status = 'Entregado' then trim(p_receiver_name) end,
      receiver_document = case when p_status = 'Entregado' then trim(p_receiver_document) end,
      proof_photo_path = case when p_status = 'Entregado' then p_proof_photo_path end,
      delivery_signature_path = case when p_status = 'Entregado' then p_signature_path end
    where p.id = p_package_id returning p.* into v_package;
  elsif v_role = 'courier' and v_driver_id is not null then
    update public.packages p set status = p_status, delivery_attempted_at = now(), delivery_note = coalesce(p_note, ''),
      delivery_lat = p_lat, delivery_lon = p_lon,
      receiver_type = case when p_status = 'Entregado' then p_receiver_type end,
      receiver_name = case when p_status = 'Entregado' then trim(p_receiver_name) end,
      receiver_document = case when p_status = 'Entregado' then trim(p_receiver_document) end,
      proof_photo_path = case when p_status = 'Entregado' then p_proof_photo_path end,
      delivery_signature_path = case when p_status = 'Entregado' then p_signature_path end
    where p.id = p_package_id and exists (
      select 1 from public.routes r where r.id = p.route_id and r.driver_id = v_driver_id
    ) returning p.* into v_package;
  else raise exception 'No autorizado'; end if;

  if v_package.id is null then raise exception 'Paquete no encontrado o no asignado a este repartidor'; end if;
  select r.driver_id into v_assigned_driver from public.routes r where r.id = v_package.route_id;
  select s.id into v_shift_id from public.courier_shifts s
    where s.driver_id = v_assigned_driver and s.ended_at is null limit 1;
  insert into public.delivery_events (
    package_id, driver_id, shift_id, actor_user_id, status, note, latitude, longitude,
    receiver_type, receiver_name, receiver_document, proof_photo_path, signature_path
  ) values (
    p_package_id, v_assigned_driver, v_shift_id, (select auth.uid()), p_status, coalesce(p_note, ''), p_lat, p_lon,
    case when p_status = 'Entregado' then p_receiver_type end,
    case when p_status = 'Entregado' then trim(p_receiver_name) end,
    case when p_status = 'Entregado' then trim(p_receiver_document) end,
    case when p_status = 'Entregado' then p_proof_photo_path end,
    case when p_status = 'Entregado' then p_signature_path end
  );
end;
$$;

revoke all on function public.record_delivery_result(text, text, text, double precision, double precision, text, text, text, text, text) from public, anon;
grant execute on function public.record_delivery_result(text, text, text, double precision, double precision, text, text, text, text, text) to authenticated;

create or replace function public.record_courier_load(p_package_ids text[])
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_driver_id text := public.current_driver_id();
  v_shift_id uuid;
  v_count integer := 0;
begin
  if public.current_app_role() <> 'courier' or v_driver_id is null then
    raise exception 'Solo un repartidor vinculado puede registrar la carga';
  end if;
  select s.id into v_shift_id from public.courier_shifts s
    where s.driver_id = v_driver_id and s.ended_at is null limit 1;
  with assigned as (
    select p.id, p.status, p.route_id
    from public.packages p join public.routes r on r.id = p.route_id
    where p.id = any(p_package_ids) and r.driver_id = v_driver_id and p.status = 'Pendiente'
    for update of p
  ), updated as (
    update public.packages p set status = 'En reparto', loaded_at = now()
    from assigned a where p.id = a.id returning p.id, p.route_id
  )
  insert into public.delivery_events (package_id, driver_id, shift_id, actor_user_id, status, note)
  select u.id, v_driver_id, v_shift_id, (select auth.uid()), 'En reparto', 'Carga registrada'
  from updated u;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.record_courier_load(text[]) from public, anon;
grant execute on function public.record_courier_load(text[]) to authenticated;

do $$
declare
  table_name text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach table_name in array array['packages', 'routes', 'delivery_events', 'courier_shifts'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = table_name
      ) then
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      end if;
    end loop;
  end if;
end;
$$;
