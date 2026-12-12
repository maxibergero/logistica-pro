-- Guarda los datos de quien recibe y la evidencia fotográfica de cada entrega.
alter table public.packages
  add column if not exists receiver_type text,
  add column if not exists receiver_name text,
  add column if not exists receiver_document text,
  add column if not exists proof_photo_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('delivery-proofs', 'delivery-proofs', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "delivery proof insert by assigned courier" on storage.objects;
create policy "delivery proof insert by assigned courier" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'delivery-proofs'
    and (
      (select public.current_app_role()) = 'admin'
      or exists (
        select 1
        from public.packages p
        join public.routes r on r.id = p.route_id
        where p.id = split_part(name, '/', 1)
          and r.driver_id = (select public.current_driver_id())
      )
    )
  );

drop policy if exists "delivery proof read by assigned courier or admin" on storage.objects;
create policy "delivery proof read by assigned courier or admin" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'delivery-proofs'
    and (
      (select public.current_app_role()) = 'admin'
      or exists (
        select 1
        from public.packages p
        join public.routes r on r.id = p.route_id
        where p.id = split_part(name, '/', 1)
          and r.driver_id = (select public.current_driver_id())
      )
    )
  );

drop function if exists public.record_delivery_result(text, text, text, double precision, double precision);
create function public.record_delivery_result(
  p_package_id text,
  p_status text,
  p_note text default '',
  p_lat double precision default null,
  p_lon double precision default null,
  p_receiver_type text default null,
  p_receiver_name text default null,
  p_receiver_document text default null,
  p_proof_photo_path text default null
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

  if p_status = 'Entregado' and (
    p_receiver_type not in ('Titular', 'Familiar', 'Vecino', 'Portero', 'Otro')
    or nullif(trim(p_receiver_name), '') is null
    or nullif(trim(p_receiver_document), '') is null
    or nullif(trim(p_proof_photo_path), '') is null
    or split_part(p_proof_photo_path, '/', 1) <> p_package_id
  ) then
    raise exception 'Para finalizar la entrega completá quién recibió, documento y foto';
  end if;

  if v_role = 'admin' then
    update public.packages
    set status = p_status,
        delivery_attempted_at = now(),
        delivery_note = coalesce(p_note, ''),
        delivery_lat = p_lat,
        delivery_lon = p_lon,
        receiver_type = case when p_status = 'Entregado' then p_receiver_type else null end,
        receiver_name = case when p_status = 'Entregado' then trim(p_receiver_name) else null end,
        receiver_document = case when p_status = 'Entregado' then trim(p_receiver_document) else null end,
        proof_photo_path = case when p_status = 'Entregado' then p_proof_photo_path else null end
    where id = p_package_id;
  elsif v_role = 'courier' and v_driver_id is not null then
    update public.packages p
    set status = p_status,
        delivery_attempted_at = now(),
        delivery_note = coalesce(p_note, ''),
        delivery_lat = p_lat,
        delivery_lon = p_lon,
        receiver_type = case when p_status = 'Entregado' then p_receiver_type else null end,
        receiver_name = case when p_status = 'Entregado' then trim(p_receiver_name) else null end,
        receiver_document = case when p_status = 'Entregado' then trim(p_receiver_document) else null end,
        proof_photo_path = case when p_status = 'Entregado' then p_proof_photo_path else null end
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

revoke all on function public.record_delivery_result(text, text, text, double precision, double precision, text, text, text, text) from public, anon;
grant execute on function public.record_delivery_result(text, text, text, double precision, double precision, text, text, text, text) to authenticated;
