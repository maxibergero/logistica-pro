-- La firma dejó de ser un requisito para registrar una entrega.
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
    or nullif(trim(p_receiver_name), '') is null
    or nullif(trim(p_receiver_document), '') is null
    or nullif(trim(p_proof_photo_path), '') is null
    or split_part(p_proof_photo_path, '/', 1) <> p_package_id
  ) then
    raise exception 'Para confirmar la entrega completá receptor, documento y foto';
  end if;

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
  else
    raise exception 'No autorizado';
  end if;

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
