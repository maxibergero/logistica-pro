-- Ejecutar una vez en Supabase > SQL Editor para guardar el orden de paradas.
alter table public.routes
  add column if not exists package_ids text[] not null default '{}';
