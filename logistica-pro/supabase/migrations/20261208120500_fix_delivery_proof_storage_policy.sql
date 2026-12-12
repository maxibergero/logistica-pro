-- Califica objects.name para evitar que se resuelva como routes.name
-- dentro de las subconsultas de las políticas de Storage.
drop policy if exists "delivery proof insert by assigned courier" on storage.objects;
create policy "delivery proof insert by assigned courier" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'delivery-proofs'
    and (
      (select public.current_app_role()) = 'admin'
      or exists (
        select 1
        from public.packages package_row
        join public.routes route_row on route_row.id = package_row.route_id
        where package_row.id = split_part(objects.name, '/', 1)
          and route_row.driver_id = (select public.current_driver_id())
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
        from public.packages package_row
        join public.routes route_row on route_row.id = package_row.route_id
        where package_row.id = split_part(objects.name, '/', 1)
          and route_row.driver_id = (select public.current_driver_id())
      )
    )
  );
