# Logística Pro

Aplicación de logística con espacios para administración y repartidores, conectados mediante Supabase.

## Desarrollo

```sh
npm install
npm run dev
```

Configurá `VITE_SUPABASE_URL` y `VITE_SUPABASE_PUBLISHABLE_KEY` en `.env.local`.

## Funciones del repartidor

El panel del repartidor usa los paquetes y recorridos asignados desde administración. En un proyecto existente, ejecutá en el SQL Editor de Supabase, en este orden:

1. `supabase/migrations/20261208_courier_operations.sql`
2. `supabase/migrations/20261208_courier_shifts.sql`

Estas migraciones habilitan nuevos estados, carga, comprobantes, historial, jornadas y horarios de repartidores. No reemplazan los vínculos actuales entre cuentas y repartidores.

La navegación abre Google Maps y comparte con ese servicio la ubicación actual del dispositivo y las direcciones elegidas del recorrido.
