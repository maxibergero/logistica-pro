-- Permite al repartidor cambiar el estado de cualquier paquete de sus recorridos.
create or replace function public.update_courier_package_status(
  p_package_id text,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_driver_id text := public.current_driver_id();
  v_shift_id uuid;
begin
  if public.current_app_role() <> 'courier' or v_driver_id is null then
    raise exception 'Cuenta de repartidor no vinculada';
  end if;

  if p_status not in (
    'Pendiente', 'En reparto', 'Entregado', 'Ausente', 'Domicilio cerrado',
    'Destinatario ausente', 'Rechazado', 'Dirección incorrecta', 'Reprogramado'
  ) then
    raise exception 'Estado de paquete no válido';
  end if;

  update public.packages p
  set status = p_status,
      delivery_attempted_at = case
        when p_status in ('Entregado', 'Ausente', 'Domicilio cerrado', 'Destinatario ausente', 'Rechazado', 'Dirección incorrecta', 'Reprogramado') then now()
        else p.delivery_attempted_at
      end,
      loaded_at = case
        when p_status = 'En reparto' then coalesce(p.loaded_at, now())
        when p_status = 'Pendiente' then null
        else p.loaded_at
      end
  where p.id = p_package_id
    and exists (
      select 1 from public.routes r
      where r.id = p.route_id and r.driver_id = v_driver_id
    );

  if not found then
    raise exception 'Paquete no encontrado o no asignado a este repartidor';
  end if;

  select s.id into v_shift_id
  from public.courier_shifts s
  where s.driver_id = v_driver_id and s.ended_at is null
  limit 1;

  insert into public.delivery_events (
    package_id, driver_id, shift_id, actor_user_id, status, note, occurred_at
  ) values (
    p_package_id, v_driver_id, v_shift_id, (select auth.uid()), p_status,
    'Estado actualizado desde el registro de entregas.', now()
  );
end;
$$;

revoke all on function public.update_courier_package_status(text, text) from public, anon;
grant execute on function public.update_courier_package_status(text, text) to authenticated;
