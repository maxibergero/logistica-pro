-- Esquema inicial para LOGÍSTICA PRO.
-- Ejecutar en Supabase > SQL Editor. No usar una service_role key en el frontend.

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'courier')),
  driver_id text unique,
  created_at timestamptz not null default now(),
  constraint courier_profile_has_driver check (role <> 'courier' or driver_id is not null)
);

create table if not exists public.drivers (
  id text primary key,
  name text not null,
  phone text not null default '',
  vehicle text not null default '',
  plate text not null default '',
  capacity integer,
  schedule text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.profiles
  drop constraint if exists profiles_driver_id_fkey;
alter table public.profiles
  add constraint profiles_driver_id_fkey
  foreign key (driver_id) references public.drivers(id) on delete restrict;

create table if not exists public.routes (
  id text primary key,
  name text not null,
  driver_id text references public.drivers(id) on delete set null,
  package_ids text[] not null default '{}',
  optimized boolean not null default false,
  geometry jsonb,
  distance double precision,
  duration double precision,
  created_at timestamptz not null default now()
);

create table if not exists public.packages (
  id text primary key,
  tracking text not null unique,
  recipient text not null,
  phone text not null default '',
  address text not null,
  zone text not null default '',
  modality text not null default 'Flex',
  status text not null default 'Pendiente'
    check (status in ('Pendiente', 'En reparto', 'Entregado', 'Ausente', 'Rechazado', 'Domicilio cerrado', 'Destinatario ausente', 'Dirección incorrecta', 'Reprogramado')),
  lat double precision,
  lon double precision,
  route_id text references public.routes(id) on delete set null,
  delivery_attempted_at timestamptz,
  delivery_note text not null default '',
  delivery_lat double precision,
  delivery_lon double precision,
  created_at timestamptz not null default now()
);

create index if not exists routes_driver_id_idx on public.routes(driver_id);
create index if not exists packages_route_id_idx on public.packages(route_id);

create table if not exists public.clients (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb
);

-- Funciones SECURITY DEFINER evitan políticas RLS recursivas al consultar profiles.
create or replace function public.current_app_role()
returns text
language sql stable security definer
set search_path = ''
as $$
  select p.role from public.profiles p where p.user_id = (select auth.uid()) limit 1;
$$;

create or replace function public.current_driver_id()
returns text
language sql stable security definer
set search_path = ''
as $$
  select p.driver_id from public.profiles p
  where p.user_id = (select auth.uid()) and p.role = 'courier' limit 1;
$$;

revoke all on function public.current_app_role() from public, anon;
revoke all on function public.current_driver_id() from public, anon;
grant execute on function public.current_app_role() to authenticated;
grant execute on function public.current_driver_id() to authenticated;

alter table public.profiles enable row level security;
alter table public.drivers enable row level security;
alter table public.routes enable row level security;
alter table public.packages enable row level security;
alter table public.clients enable row level security;
alter table public.app_settings enable row level security;

grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.drivers, public.routes, public.packages, public.clients, public.app_settings to authenticated;

create policy "profile self or admin read" on public.profiles
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.current_app_role()) = 'admin');

create policy "admin manages drivers" on public.drivers
  for all to authenticated
  using ((select public.current_app_role()) = 'admin')
  with check ((select public.current_app_role()) = 'admin');
create policy "courier reads own driver record" on public.drivers
  for select to authenticated
  using (id = (select public.current_driver_id()));

create policy "admin manages routes" on public.routes
  for all to authenticated
  using ((select public.current_app_role()) = 'admin')
  with check ((select public.current_app_role()) = 'admin');
create policy "courier reads assigned routes" on public.routes
  for select to authenticated
  using (driver_id = (select public.current_driver_id()));

create policy "admin manages packages" on public.packages
  for all to authenticated
  using ((select public.current_app_role()) = 'admin')
  with check ((select public.current_app_role()) = 'admin');
create policy "courier reads assigned packages" on public.packages
  for select to authenticated
  using (
    route_id is not null and exists (
      select 1 from public.routes r
      where r.id = packages.route_id
        and r.driver_id = (select public.current_driver_id())
    )
  );

create policy "admin manages clients" on public.clients
  for all to authenticated
  using ((select public.current_app_role()) = 'admin')
  with check ((select public.current_app_role()) = 'admin');
create policy "admin manages app settings" on public.app_settings
  for all to authenticated
  using ((select public.current_app_role()) = 'admin')
  with check ((select public.current_app_role()) = 'admin');

-- El repartidor solo puede registrar resultado, nota y ubicación de una entrega asignada.
create or replace function public.record_delivery_result(
  p_package_id text,
  p_status text,
  p_note text default '',
  p_lat double precision default null,
  p_lon double precision default null
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role text := public.current_app_role();
  v_driver_id text := public.current_driver_id();
begin
  if p_status not in ('Entregado', 'Ausente', 'Rechazado') then
    raise exception 'Resultado de entrega no válido';
  end if;

  if v_role = 'admin' then
    update public.packages
    set status = p_status,
        delivery_attempted_at = now(),
        delivery_note = coalesce(p_note, ''),
        delivery_lat = p_lat,
        delivery_lon = p_lon
    where id = p_package_id;
  elsif v_role = 'courier' and v_driver_id is not null then
    update public.packages p
    set status = p_status,
        delivery_attempted_at = now(),
        delivery_note = coalesce(p_note, ''),
        delivery_lat = p_lat,
        delivery_lon = p_lon
    where p.id = p_package_id
      and exists (
        select 1 from public.routes r
        where r.id = p.route_id and r.driver_id = v_driver_id
      );
  else
    raise exception 'No autorizado';
  end if;

  if not found then
    raise exception 'Paquete no encontrado o no asignado a este repartidor';
  end if;
end;
$$;

revoke all on function public.record_delivery_result(text, text, text, double precision, double precision) from public, anon;
grant execute on function public.record_delivery_result(text, text, text, double precision, double precision) to authenticated;

create or replace function public.link_courier_account(
  p_email text,
  p_driver_id text
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  if public.current_app_role() <> 'admin' then
    raise exception 'Solo el administrador puede vincular cuentas';
  end if;

  if not exists (
    select 1 from public.drivers d
    where d.id = p_driver_id and d.active = true
  ) then
    raise exception 'El repartidor no existe o está inactivo';
  end if;

  select u.id into v_user_id
  from auth.users u
  where lower(u.email) = lower(trim(p_email))
  limit 1;

  if v_user_id is null then
    raise exception 'No existe una cuenta con ese correo. Primero enviá la invitación desde Authentication > Users';
  end if;

  insert into public.profiles (user_id, role, driver_id)
  values (v_user_id, 'courier', p_driver_id)
  on conflict (user_id) do update
    set role = 'courier', driver_id = excluded.driver_id
    where public.profiles.role <> 'admin';

  if not found then
    raise exception 'No se puede reemplazar el perfil de administrador';
  end if;
end;
$$;

revoke all on function public.link_courier_account(text, text) from public, anon;
grant execute on function public.link_courier_account(text, text) to authenticated;
