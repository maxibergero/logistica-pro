alter table public.drivers
  add column if not exists account_email text;

update public.drivers d
set account_email = lower(u.email)
from public.profiles p
join auth.users u on u.id = p.user_id
where p.driver_id = d.id
  and p.role = 'courier'
  and d.account_email is null;

create or replace function public.link_courier_account(
  p_email text,
  p_driver_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_email text := lower(trim(p_email));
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
  where lower(u.email) = v_email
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

  update public.drivers
  set account_email = null
  where account_email = v_email and id <> p_driver_id;

  update public.drivers
  set account_email = v_email
  where id = p_driver_id;
end;
$$;

revoke all on function public.link_courier_account(text, text) from public, anon;
grant execute on function public.link_courier_account(text, text) to authenticated;
