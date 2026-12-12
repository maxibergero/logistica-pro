import { supabase } from "./supabaseClient";

const TABLES = ["packages", "drivers", "clients", "routes"];
const MIGRATION_FLAG = "lp_supabase_initialized";

function unwrap(result, label) {
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  return result.data || [];
}

function mergeById(localRows, cloudRows) {
  const merged = new Map((cloudRows || []).map(row => [row.id, row]));
  (localRows || []).forEach(row => {
    if (!merged.has(row.id)) merged.set(row.id, row);
  });
  return [...merged.values()];
}

export async function loadWorkspace(localWorkspace) {
  const results = await Promise.all([
    ...TABLES.map(table => supabase.from(table).select("*")),
    supabase.from("app_settings").select("key, value").eq("key", "depot").maybeSingle()
  ]);
  const [packagesRows, driversRows, clientsRows, routesRows] = TABLES.map((table, index) => unwrap(results[index], `No se pudieron cargar ${table}`));
  const settingsResult = results[4];
  if (settingsResult.error) throw new Error(`No se pudo cargar el depósito: ${settingsResult.error.message}`);

  const packages = packagesRows.map(({ route_id, ...pkg }) => ({ ...pkg, routeId: route_id || "" }));
  const loadTimestamp = new Date().toISOString();
  const routes = routesRows.map(({ driver_id, package_ids, ...route }) => ({
    ...route,
    created_at: route.created_at || loadTimestamp,
    driverId: driver_id || "",
    packageIds: package_ids?.length
      ? package_ids
      : packages.filter(pkg => pkg.routeId === route.id).map(pkg => pkg.id)
  }));

  let workspace = {
    packages,
    drivers: driversRows,
    clients: clientsRows,
    routes,
    depot: settingsResult.data?.value ?? null
  };
  const migrationComplete = localStorage.getItem(MIGRATION_FLAG) === "1";
  if (!migrationComplete) {
    const mergedPackages = mergeById(localWorkspace.packages, packages);
    const seenTracking = new Set();
    workspace.packages = mergedPackages.filter(pkg => {
      const tracking = (pkg.tracking || "").trim().toLowerCase();
      if (tracking && seenTracking.has(tracking)) return false;
      if (tracking) seenTracking.add(tracking);
      return true;
    });
    workspace.drivers = mergeById(localWorkspace.drivers, driversRows);
    workspace.clients = mergeById(localWorkspace.clients, clientsRows);
    workspace.routes = mergeById(localWorkspace.routes, routes);
    workspace.routes = workspace.routes.map(route => {
      const ids = new Set(route.packageIds || []);
      workspace.packages.forEach(pkg => { if (pkg.routeId === route.id) ids.add(pkg.id); });
      return { ...route, created_at: route.created_at || loadTimestamp, packageIds: [...ids] };
    });
    workspace.depot = settingsResult.data?.value ?? localWorkspace.depot;
  }

  return {
    workspace,
    importedFromBrowser: !migrationComplete
  };
}

export function markWorkspaceInitialized() {
  localStorage.setItem(MIGRATION_FLAG, "1");
}

function packageRow(pkg) {
  const { routeId, ...rest } = pkg;
  return { ...rest, route_id: routeId || null };
}

function routeRow(route) {
  const { driverId, packageIds, ...rest } = route;
  return { ...rest, created_at: rest.created_at || new Date().toISOString(), driver_id: driverId || null, package_ids: packageIds || [] };
}

function toRows(table, rows) {
  if (table === "packages") return rows.map(packageRow);
  if (table === "routes") return rows.map(routeRow);
  if (table === "drivers") return rows.map(driver => ({
    ...driver,
    phone: driver.phone ?? "",
    vehicle: driver.vehicle ?? "",
    plate: driver.plate ?? "",
    capacity: driver.capacity ?? null,
    active: driver.active !== false
  }));
  return rows;
}

function equalRows(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function syncRows(table, current, previous) {
  const currentRows = toRows(table, current);
  const previousRows = previous ? toRows(table, previous) : [];
  const currentById = new Map(currentRows.map(row => [row.id, row]));
  const previousById = new Map(previousRows.map(row => [row.id, row]));
  const changed = currentRows.filter(row => !equalRows(row, previousById.get(row.id)));
  const removedIds = previousRows.filter(row => !currentById.has(row.id)).map(row => row.id);

  if (changed.length) {
    const { error } = await supabase.from(table).upsert(changed, { onConflict: "id" });
    if (error) throw new Error(`No se pudieron guardar ${table}: ${error.message}`);
  }

  if (removedIds.length) {
    const { error } = await supabase.from(table).delete().in("id", removedIds);
    if (error) throw new Error(`No se pudieron quitar registros de ${table}: ${error.message}`);
  }
}

export async function saveWorkspace(workspace, previous) {
  // Upserts primero: mantienen válidas las claves foráneas de recorridos y paquetes.
  await syncRows("drivers", workspace.drivers, previous?.drivers);
  await syncRows("routes", workspace.routes, previous?.routes);
  await syncRows("packages", workspace.packages, previous?.packages);
  await syncRows("clients", workspace.clients, previous?.clients);

  if (!equalRows(workspace.depot, previous?.depot)) {
    if (workspace.depot) {
      const { error } = await supabase.from("app_settings").upsert(
        { key: "depot", value: workspace.depot },
        { onConflict: "key" }
      );
      if (error) throw new Error(`No se pudo guardar el depósito: ${error.message}`);
    } else if (previous?.depot) {
      const { error } = await supabase.from("app_settings").delete().eq("key", "depot");
      if (error) throw new Error(`No se pudo quitar el depósito: ${error.message}`);
    }
  }
}
