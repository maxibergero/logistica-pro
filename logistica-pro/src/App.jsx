
import { useEffect, useRef, useState } from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  Polygon,
  useMap
} from "react-leaflet";

import L from "leaflet";
import "leaflet/dist/leaflet.css";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

import "./App.css";
import PackageScanner from "./PackageScanner";
import AuthGate from "./AuthGate";
import CourierApp from "./CourierApp";
import { loadWorkspace, markWorkspaceInitialized, saveWorkspace } from "./lib/workspaceSync";
import { supabase } from "./lib/supabaseClient";

delete L.Icon.Default.prototype._getIconUrl;

L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow
});

const DEPOT_ADDRESS =
  "Hernando de Magallanes 3689, Córdoba, Argentina";

const C = {
  blue: "#3478f6",
  green: "#16a36a",
  yellow: "#d99a20",
  purple: "#9660dc",
  red: "#dc4545",
  orange: "#e58a32"
};

// IDENTIFICADOR COMPATIBLE CON DISTINTOS NAVEGADORES
const makeId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// LECTURA SEGURA DEL ALMACENAMIENTO
function readStorage(key, fallback = []) {
  try {
    const saved = localStorage.getItem(key);

    if (saved === null) return fallback;

    const parsed = JSON.parse(saved);

    if (Array.isArray(fallback) && !Array.isArray(parsed)) {
      return fallback;
    }

    return parsed;
  } catch {
    return fallback;
  }
}

// MARCADOR NUMERADO PARA LAS PARADAS
function createNumberedIcon(number, background = C.blue) {
  const label = number > 99 ? "99+" : String(number);

  return L.divIcon({
    className: "numbered-map-marker",
    html: `
      <div style="
        width:34px;
        height:34px;
        border-radius:50%;
        background:${background};
        color:white;
        border:3px solid white;
        box-shadow:0 2px 8px rgba(0,0,0,.55);
        display:flex;
        align-items:center;
        justify-content:center;
        font-size:14px;
        font-weight:800;
      ">${label}</div>
    `,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -17]
  });
}

function isPointInsidePolygon(point, polygon) {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / ((yj - yi) || Number.EPSILON) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

function MapAreaSelector({ active, candidates, onSelect, resetKey, undoKey }) {
  const map = useMap();
  const [polygons, setPolygons] = useState([]);
  const [preview, setPreview] = useState([]);
  const drawing = useRef(false);
  const points = useRef([]);
  const candidatesRef = useRef(candidates);
  const onSelectRef = useRef(onSelect);
  candidatesRef.current = candidates;
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (resetKey) {
      setPolygons([]);
      setPreview([]);
    }
  }, [resetKey]);

  useEffect(() => {
    if (undoKey) setPolygons(old => old.slice(0, -1));
  }, [undoKey]);

  useEffect(() => {
    const container = map.getContainer();
    const pointFromEvent = event => {
      const rect = container.getBoundingClientRect();
      return map.containerPointToLatLng([event.clientX - rect.left, event.clientY - rect.top]);
    };
    const start = event => {
      if (!active || event.button !== 0 || event.target.closest?.(".leaflet-control")) return;
      drawing.current = true;
      points.current = [pointFromEvent(event)];
      setPreview(points.current);
      map.dragging.disable();
      container.classList.add("map-area-drawing");
      event.preventDefault();
    };
    const move = event => {
      if (!drawing.current) return;
      const next = pointFromEvent(event);
      const previous = points.current.at(-1);
      if (!previous || map.latLngToContainerPoint(previous).distanceTo(map.latLngToContainerPoint(next)) > 7) {
        points.current = [...points.current, next];
        setPreview(points.current);
      }
    };
    const finish = () => {
      if (!drawing.current) return;
      drawing.current = false;
      container.classList.remove("map-area-drawing");
      map.dragging.enable();
      const drawn = points.current;
      if (drawn.length < 3) {
        setPreview([]);
        onSelectRef.current([]);
        return;
      }
      const closedPolygon = [...drawn, drawn[0]];
      const selected = candidatesRef.current
        .filter(pkg => isPointInsidePolygon([pkg.lon, pkg.lat], drawn.map(point => [point.lng, point.lat])))
        .map(pkg => pkg.id);
      setPreview([]);
      if (selected.length) setPolygons(old => [...old, closedPolygon]);
      onSelectRef.current(selected);
    };
      container.addEventListener("pointerdown", start, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    return () => {
      container.removeEventListener("pointerdown", start, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      container.classList.remove("map-area-drawing");
      if (drawing.current) map.dragging.enable();
      drawing.current = false;
    };
  }, [active, map]);

  return <>
    {polygons.map((shape, index) => <Polygon key={`selected-area-${index}`} positions={shape} pathOptions={{ color: "#ff9d43", weight: 3, fillColor: "#ff9d43", fillOpacity: .14, dashArray: "7 5", interactive: false }}/>)}
    {preview.length > 1 && <Polygon positions={preview} pathOptions={{ color: "#ff9d43", weight: 3, fillColor: "#ff9d43", fillOpacity: .14, dashArray: "7 5", interactive: false }}/>}
  </>;
}

function LogisticsApp({ profile, onSignOut }) {
  const [section, setSection] = useState("dashboard");
  const [courierPreview, setCourierPreview] = useState(false);

  // CONTROL DEL ESCÁNER
  const [showScanner, setShowScanner] = useState(false);

  const [dashboardFilter, setDashboardFilter] = useState("");

  const [routePage, setRoutePage] = useState("center");
  const [selectedRouteId, setSelectedRouteId] = useState("");

  const [packages, setPackages] = useState(
    () => readStorage("lp_packages")
  );

  const [drivers, setDrivers] = useState(
    () => readStorage("lp_drivers")
  );

  const [clients, setClients] = useState(
    () => readStorage("lp_clients")
  );

  const [routes, setRoutes] = useState(
    () => readStorage("lp_routes")
  );

  const [depot, setDepot] = useState(
    () => readStorage("lp_depot", null)
  );
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");
  const [workspaceRetryTick, setWorkspaceRetryTick] = useState(0);
  const [profileDeliveryEvents, setProfileDeliveryEvents] = useState([]);
  const [profileShiftSessions, setProfileShiftSessions] = useState([]);
  const [profileDeliveryLoading, setProfileDeliveryLoading] = useState(false);
  const [profileDeliveryError, setProfileDeliveryError] = useState("");
  const [mapCourierShifts, setMapCourierShifts] = useState([]);
  const [mapCourierShiftsLoading, setMapCourierShiftsLoading] = useState(false);
  const [mapCourierShiftsError, setMapCourierShiftsError] = useState("");
  const lastSavedWorkspace = useRef(null);
  const saveQueue = useRef(Promise.resolve());

  const [proposals, setProposals] = useState({});
  const [selectedPackagesByRoute, setSelectedPackagesByRoute] = useState({});
  const [searchPackage, setSearchPackage] = useState({});
  const [filterZone, setFilterZone] = useState({});

  const [trackingSearch, setTrackingSearch] = useState("");
  const [packageTrackingFilter, setPackageTrackingFilter] = useState("");
  const [packageStatusFilter, setPackageStatusFilter] = useState("Todos");
  const [packageReassignmentOpenId, setPackageReassignmentOpenId] = useState("");

  const [form, setForm] = useState({
    tracking: "",
    recipient: "",
    phone: "",
    address: "",
    zone: "",
    modality: "Flex",
    lat: null,
    lon: null
  });

  const [driverName, setDriverName] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [driverVehicle, setDriverVehicle] = useState("");
  const [driverPlate, setDriverPlate] = useState("");
  const [driverCapacity, setDriverCapacity] = useState("");
  const [driverSchedule, setDriverSchedule] = useState("");
  const [editingDriverId, setEditingDriverId] = useState("");
  const [editingDriverName, setEditingDriverName] = useState("");
  const [editingDriverPhone, setEditingDriverPhone] = useState("");
  const [editingDriverVehicle, setEditingDriverVehicle] = useState("");
  const [editingDriverPlate, setEditingDriverPlate] = useState("");
  const [editingDriverCapacity, setEditingDriverCapacity] = useState("");
  const [editingDriverSchedule, setEditingDriverSchedule] = useState("");
  const [driverSearch, setDriverSearch] = useState("");
  const [driverFilter, setDriverFilter] = useState("all");
  const [courierAccessEmail, setCourierAccessEmail] = useState("");
  const [courierAccessDriverId, setCourierAccessDriverId] = useState("");
  const [linkingCourier, setLinkingCourier] = useState(false);
  const [courierAccessMessage, setCourierAccessMessage] = useState("");
  const [routeTransferTargets, setRouteTransferTargets] = useState({});
  const [expandedDriverRoutes, setExpandedDriverRoutes] = useState({});
  const [clientName, setClientName] = useState("");
  const [routeName, setRouteName] = useState("");
  const [routeDriver, setRouteDriver] = useState("");

  const [locating, setLocating] = useState(false);
  const [mapMessage, setMapMessage] = useState("");
  const [optimizing, setOptimizing] = useState("");
  const [mapAreaSelectionActive, setMapAreaSelectionActive] = useState(false);
  const [mapAreaPackageIds, setMapAreaPackageIds] = useState([]);
  const [mapAreaSelectionBatches, setMapAreaSelectionBatches] = useState([]);
  const [mapAreaResetKey, setMapAreaResetKey] = useState(0);
  const [mapAreaUndoKey, setMapAreaUndoKey] = useState(0);
  const [mapAreaDriverId, setMapAreaDriverId] = useState("");
  const [mapAreaRouteName, setMapAreaRouteName] = useState("");

  const activeDrivers = drivers.filter(driver => driver.active !== false);
  const filteredPackages = packages.filter(pkg =>
    (pkg.tracking || "").toLowerCase().includes(packageTrackingFilter.trim().toLowerCase()) &&
    (packageStatusFilter === "Todos" ||
      (packageStatusFilter === "Entregados" ? pkg.status === "Entregado" : pkg.status !== "Entregado"))
  );

  // CARGAR LOS DATOS COMPARTIDOS; SI LA BASE ESTÁ VACÍA, IMPORTAR EL NAVEGADOR ACTUAL.
  useEffect(() => {
    let active = true;
    const localWorkspace = {
      packages: readStorage("lp_packages"),
      drivers: readStorage("lp_drivers"),
      clients: readStorage("lp_clients"),
      routes: readStorage("lp_routes"),
      depot: readStorage("lp_depot", null)
    };

    loadWorkspace(localWorkspace).then(async result => {
      if (result.importedFromBrowser) {
        await saveWorkspace(result.workspace, null);
        markWorkspaceInitialized();
      }
      if (!active) return;
      const workspace = result.workspace;
      setPackages(workspace.packages);
      setDrivers(workspace.drivers);
      setClients(workspace.clients);
      setRoutes(workspace.routes);
      setDepot(workspace.depot);
      lastSavedWorkspace.current = workspace;
      setWorkspaceError("");
      setWorkspaceReady(true);
    }).catch(error => {
      if (!active) return;
      setWorkspaceError(error.message || "No se pudieron cargar los datos compartidos.");
    });

    return () => { active = false; };
  }, []);

  // LOS RESULTADOS QUE REGISTRA EL REPARTIDOR SE REFLEJAN EN EL PANEL ADMIN EN VIVO.
  useEffect(() => {
    if (!workspaceReady) return undefined;
    const channel = supabase.channel("admin-package-updates")
      .on("postgres_changes", { event: "*", schema: "public", table: "packages" }, payload => {
        if (payload.eventType === "DELETE") {
          setPackages(old => old.filter(pkg => pkg.id !== payload.old.id));
          return;
        }
        const { route_id, ...row } = payload.new;
        const incoming = { ...row, routeId: route_id || "" };
        setPackages(old => {
          const exists = old.some(pkg => pkg.id === incoming.id);
          return exists
            ? old.map(pkg => pkg.id === incoming.id ? { ...pkg, ...incoming } : pkg)
            : [...old, incoming];
        });
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [workspaceReady]);

  useEffect(() => {
    if (!workspaceReady || section !== "profiles") return undefined;
    let active = true;
    const loadProfileDeliveries = async () => {
      setProfileDeliveryLoading(true);
      const shiftsResult = await supabase.from("courier_shifts")
        .select("id,driver_id,started_at,ended_at")
        .order("started_at", { ascending: false })
        .limit(1000);
      const events = [];
      let offset = 0;
      let error = null;
      while (true) {
        const result = await supabase.from("delivery_events")
          .select("id,package_id,driver_id,status,occurred_at")
          .eq("status", "Entregado")
          .order("occurred_at", { ascending: false })
          .range(offset, offset + 999);
        if (result.error) { error = result.error; break; }
        events.push(...(result.data || []));
        if (!result.data || result.data.length < 1000) break;
        offset += 1000;
      }
      if (!active) return;
      setProfileDeliveryEvents(events);
      setProfileShiftSessions(shiftsResult.data || []);
      setProfileDeliveryError(error?.message || shiftsResult.error?.message || "");
      setProfileDeliveryLoading(false);
    };
    loadProfileDeliveries();
    const channel = supabase.channel("admin-profile-delivery-events")
      .on("postgres_changes", { event: "*", schema: "public", table: "delivery_events" }, loadProfileDeliveries)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "packages" }, loadProfileDeliveries)
      .subscribe();
    return () => { active = false; supabase.removeChannel(channel); };
  }, [workspaceReady, section]);

  useEffect(() => {
    if (!workspaceReady || section !== "map") return undefined;
    let active = true;
    const loadMapCourierShifts = async () => {
      setMapCourierShiftsLoading(true);
      const { data, error } = await supabase.from("courier_shifts")
        .select("id,driver_id,started_at,ended_at")
        .order("started_at", { ascending: false })
        .limit(1000);
      if (!active) return;
      setMapCourierShifts(data || []);
      setMapCourierShiftsError(error?.message || "");
      setMapCourierShiftsLoading(false);
    };
    loadMapCourierShifts();
    const channel = supabase.channel("admin-map-courier-shifts")
      .on("postgres_changes", { event: "*", schema: "public", table: "courier_shifts" }, loadMapCourierShifts)
      .subscribe();
    return () => { active = false; supabase.removeChannel(channel); };
  }, [workspaceReady, section]);
  // GUARDAR DATOS EN SUPABASE Y CONSERVAR UNA COPIA LOCAL.
  useEffect(() => {
    if (!workspaceReady) return;

    try {
      localStorage.setItem("lp_packages", JSON.stringify(packages));
      localStorage.setItem("lp_drivers", JSON.stringify(drivers));
      localStorage.setItem("lp_clients", JSON.stringify(clients));
      localStorage.setItem("lp_routes", JSON.stringify(routes));
      localStorage.setItem("lp_depot", JSON.stringify(depot));
    } catch (error) {
      console.error("No se pudieron guardar los datos:", error);
    }

    const workspace = { packages, drivers, clients, routes, depot };
    const previous = lastSavedWorkspace.current;
    saveQueue.current = saveQueue.current
      .catch(() => {})
      .then(() => saveWorkspace(workspace, previous))
      .then(() => {
        lastSavedWorkspace.current = workspace;
        setWorkspaceError("");
      })
      .catch(error => setWorkspaceError(error.message || "No se pudieron sincronizar los cambios."));
  }, [workspaceReady, packages, drivers, clients, routes, depot, workspaceRetryTick]);

  function retryWorkspaceSync() {
    const createdAt = new Date().toISOString();
    setRoutes(old => old.map(route => route.created_at ? route : { ...route, created_at: createdAt }));
    setWorkspaceError("");
    setWorkspaceRetryTick(value => value + 1);
  }

  const delivered = packages.filter(
    p => p.status === "Entregado"
  ).length;

  const inRoute = packages.filter(
    p => p.status === "En reparto"
  ).length;

  const availablePackages = packages.filter(p => {
    const inExistingRoute = routes.some(
      route => route.id === p.routeId || (route.packageIds || []).includes(p.id)
    );
    return !inExistingRoute && p.status !== "Entregado";
  });
  const mapSelectablePackages = packages.filter(p =>
    p.status !== "Entregado" && Number.isFinite(p.lat) && Number.isFinite(p.lon)
  );

  const selectedRoute = routes.find(
    r => r.id === selectedRouteId
  );
  const activeMapAreaRoute = getActiveMapRoute(mapAreaDriverId);

  const dashboardPackages = packages.filter(p =>
    dashboardFilter === "Todos" ||
    (dashboardFilter === "No entregados" ? p.status !== "Entregado" : p.status === dashboardFilter)
  );

  function goToSection(value) {
    setSection(value);

    if (value === "routes") {
      setRoutePage("center");
    }
  }

  function openRoute(routeId) {
    setSelectedRouteId(routeId);
    setRoutePage("detail");
  }

  function getRouteItems(route) {
    if (!route) return [];

    const ids = new Set(route.packageIds || []);
    packages.forEach(p => {
      if (p.routeId === route.id) ids.add(p.id);
    });

    return [...ids]
      .map(id => packages.find(p => p.id === id))
      .filter(Boolean);
  }

  function getActiveMapRoute(driverId) {
    if (!driverId) return null;
    const latestShift = mapCourierShifts.find(shift => shift.driver_id === driverId);
    return routes
      .filter(route => route.driverId === driverId)
      .filter(route => !latestShift || !latestShift.ended_at || new Date(route.created_at || 0).getTime() > new Date(latestShift.ended_at).getTime())
      .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))[0] || null;
  }

  function getMapPackageColor(pkg) {
    const route = routes.find(item => item.id === pkg.routeId || (item.packageIds || []).includes(pkg.id));
    if (!route?.driverId) return C.blue;
    const driverIndex = drivers.findIndex(driver => driver.id === route.driverId);
    if (driverIndex < 0) return "#64748b";
    const hue = Math.round((driverIndex * 137.508 + 16) % 360);
    return `hsl(${hue}, 72%, 46%)`;
  }

  function updatePackage(id, changes) {
    const current = packages.find(p => p.id === id);
    const locationChanged = current &&
      ["address", "zone", "lat", "lon"].some(
        key => Object.hasOwn(changes, key) && current[key] !== changes[key]
      );

    setPackages(old =>
      old.map(p =>
        p.id === id ? { ...p, ...changes } : p
      )
    );

    if (locationChanged) invalidateRoutesForPackages([id]);
  }

  function reassignPackage(pkg, targetDriverId) {
    if (pkg.status === "Entregado") return;
    const targetDriver = activeDrivers.find(driver => driver.id === targetDriverId);
    if (!targetDriver) {
      alert("Seleccioná un repartidor activo.");
      return;
    }

    const currentRoute = routes.find(route => route.id === pkg.routeId || (route.packageIds || []).includes(pkg.id));
    if (currentRoute?.driverId === targetDriver.id) {
      alert("El paquete ya está asignado a ese repartidor.");
      return;
    }
    const targetRoute = routes
      .filter(route => route.driverId === targetDriver.id && route.id !== currentRoute?.id)
      .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))[0];
    const targetItems = targetRoute ? getRouteItems(targetRoute) : [];
    const targetLoad = targetItems.filter(item => item.id !== pkg.id && item.status !== "Entregado").length + 1;
    if (targetDriver.capacity > 0 && targetLoad > targetDriver.capacity) {
      alert(`El recorrido quedaría con ${targetLoad} paquetes pendientes y la capacidad de ${targetDriver.name} es ${targetDriver.capacity}.`);
      return;
    }

    const newRouteId = targetRoute?.id || makeId();
    const newRoute = targetRoute || {
      id: newRouteId,
      created_at: new Date().toISOString(),
      name: `Reasignación - ${pkg.tracking || "paquete"}`,
      driverId: targetDriver.id,
      packageIds: []
    };
    setRoutes(old => {
      const updated = old.map(route => {
        if (route.id === currentRoute?.id) {
          return { ...route, packageIds: (route.packageIds || []).filter(id => id !== pkg.id), optimized: false, geometry: null, distance: null, duration: null };
        }
        if (route.id === newRouteId) {
          return { ...route, packageIds: [...new Set([...(route.packageIds || []), pkg.id])], optimized: false, geometry: null, distance: null, duration: null };
        }
        return route;
      });
      return targetRoute ? updated : [...updated, { ...newRoute, packageIds: [pkg.id] }];
    });
    setPackages(old => old.map(item => item.id === pkg.id ? { ...item, routeId: newRouteId } : item));
    setPackageReassignmentOpenId("");
  }

  function invalidateRoutesForPackages(packageIds) {
    const changedIds = new Set(packageIds);
    const affectedRouteIds = routes
      .filter(route =>
        (route.packageIds || []).some(id => changedIds.has(id)) ||
        packages.some(p => changedIds.has(p.id) && p.routeId === route.id) ||
        (proposals[route.id]?.packageIds || []).some(id => changedIds.has(id))
      )
      .map(route => route.id);

    if (!affectedRouteIds.length) return;

    setRoutes(old => old.map(route =>
      affectedRouteIds.includes(route.id)
        ? { ...route, optimized: false, geometry: null, distance: null, duration: null }
        : route
    ));
    setProposals(old => {
      const next = { ...old };
      affectedRouteIds.forEach(routeId => delete next[routeId]);
      return next;
    });
  }

  function deletePackage(pkg) {
    const confirmar = window.confirm(
      `¿Estás seguro de eliminar el paquete ${pkg.tracking}? Esta acción no se puede deshacer.`
    );

    if (!confirmar) return;

    const affectedRouteIds = routes
      .filter(route =>
        route.id === pkg.routeId ||
        (route.packageIds || []).includes(pkg.id)
      )
      .map(route => route.id);

    setPackages(old =>
      old.filter(item => item.id !== pkg.id)
    );

    setRoutes(old =>
      old.map(route => {
        if (!affectedRouteIds.includes(route.id)) {
          return route;
        }

        return {
          ...route,
          packageIds: (route.packageIds || []).filter(
            id => id !== pkg.id
          ),
          optimized: false,
          geometry: null,
          distance: null,
          duration: null
        };
      })
    );

    setSelectedPackagesByRoute(old => {
      const updated = {};

      Object.entries(old).forEach(([routeId, ids]) => {
        updated[routeId] = (ids || []).filter(
          id => id !== pkg.id
        );
      });

      return updated;
    });

    setProposals(old => {
      const updated = { ...old };

      affectedRouteIds.forEach(routeId => {
        delete updated[routeId];
      });

      return updated;
    });

    if (
      trackingSearch.trim().toLowerCase() ===
      (pkg.tracking || "").trim().toLowerCase()
    ) {
      setTrackingSearch("");
    }

    alert("Paquete eliminado correctamente.");
  }

  function findPackageByTracking(code) {
    const normalizedCode = code.trim().toLowerCase();

    if (!normalizedCode) return null;

    return packages.find(
      p =>
        (p.tracking || "").trim().toLowerCase() === normalizedCode
    ) || null;
  }

  async function openDeliveryProof(path) {
    if (!path) return;
    const { data, error } = await supabase.storage
      .from("delivery-proofs")
      .createSignedUrl(path, 60);
    if (error) {
      alert(`No se pudo abrir el comprobante: ${error.message}`);
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  // UBICACIÓN ACTUAL DEL PAQUETE
  function getPackageLocation(pkg) {
    if (!pkg) return null;

    if (pkg.status === "Entregado") {
      return {
        type: "Entregado",
        name: "ENTREGA COMPLETADA",
        color: C.green
      };
    }

    const assignedRoute = routes.find(
      r =>
        r.id === pkg.routeId ||
        (r.packageIds || []).includes(pkg.id)
    );

    if (!assignedRoute) {
      return {
        type: "Depósito",
        name: "DEPÓSITO",
        color: C.yellow
      };
    }

    const driver = drivers.find(
      d => d.id === assignedRoute.driverId
    );

    if (!driver) {
      return {
        type: "Depósito",
        name: "SIN REPARTIDOR ASIGNADO",
        color: C.orange
      };
    }

    return {
      type: "Repartidor",
      name: driver.name,
      route: assignedRoute.name,
      color: C.green
    };
  }

  function discardProposal(routeId) {
    setProposals(old => {
      const updated = { ...old };
      delete updated[routeId];
      return updated;
    });
  }

  // RECIBIR LOS DATOS DEL ESCÁNER
  function handleScannerResult(data) {
    setForm(old => ({
      ...old,
      tracking: data.tracking || old.tracking,
      recipient: data.recipient || old.recipient,
      phone: data.phone || old.phone,
      address: data.address || old.address,
      zone: data.zone || old.zone,
      lat: null,
      lon: null
    }));

    setShowScanner(false);

    alert(
      "Datos del escáner cargados. Revisá la información antes de guardar."
    );
  }

  // REGISTRAR PAQUETE
  function addPackage(e) {
    e.preventDefault();

    if (
      !form.tracking.trim() ||
      !form.recipient.trim() ||
      !form.address.trim()
    ) {
      alert("Completá código, destinatario y dirección.");
      return;
    }

    if (
      packages.some(
        p => (p.tracking || "").trim().toLowerCase() ===
          form.tracking.trim().toLowerCase()
      )
    ) {
      alert("El código de seguimiento ya existe.");
      return;
    }

    setPackages(old => [
      ...old,
      {
        ...form,
        tracking: form.tracking.trim(),
        recipient: form.recipient.trim(),
        address: form.address.trim(),
        id: makeId(),
        status: "Pendiente",
        routeId: ""
      }
    ]);

    setForm({
      tracking: "",
      recipient: "",
      phone: "",
      address: "",
      zone: "",
      modality: "Flex",
      lat: null,
      lon: null
    });
  }

  function addDriver(e) {
    e.preventDefault();

    if (!driverName.trim()) return;

    const capacity = driverCapacity.trim() ? Number(driverCapacity) : null;
    if (capacity !== null && (!Number.isSafeInteger(capacity) || capacity < 1)) {
      alert("La capacidad debe ser un número entero mayor que cero.");
      return;
    }

    if (drivers.some(driver =>
      driver.name.trim().toLowerCase() === driverName.trim().toLowerCase()
    )) {
      alert("Ya existe un repartidor con ese nombre.");
      return;
    }

    setDrivers(old => [
      ...old,
      {
        id: makeId(),
        name: driverName.trim(),
        phone: driverPhone.trim(),
        vehicle: driverVehicle.trim(),
        plate: driverPlate.trim().toUpperCase(),
        capacity,
        schedule: driverSchedule.trim(),
        active: true
      }
    ]);

    setDriverName("");
    setDriverPhone("");
    setDriverVehicle("");
    setDriverPlate("");
    setDriverCapacity("");
    setDriverSchedule("");
  }

  async function linkCourierAccount(e) {
    e.preventDefault();
    setCourierAccessMessage("");
    setLinkingCourier(true);
    const { error } = await supabase.rpc("link_courier_account", {
      p_email: courierAccessEmail.trim(),
      p_driver_id: courierAccessDriverId
    });
    if (error) {
      setCourierAccessMessage(error.message);
    } else {
      const linkedDriver = drivers.find(driver => driver.id === courierAccessDriverId);
      setCourierAccessMessage(`Acceso vinculado a ${linkedDriver?.name || "el repartidor"}.`);
      setCourierAccessEmail("");
      setCourierAccessDriverId("");
    }
    setLinkingCourier(false);
  }

  function startEditingDriver(driver) {
    setEditingDriverId(driver.id);
    setEditingDriverName(driver.name || "");
    setEditingDriverPhone(driver.phone || "");
    setEditingDriverVehicle(driver.vehicle || "");
    setEditingDriverPlate(driver.plate || "");
    setEditingDriverCapacity(driver.capacity ? String(driver.capacity) : "");
    setEditingDriverSchedule(driver.schedule || "");
  }

  function saveDriver(e) {
    e.preventDefault();
    const name = editingDriverName.trim();
    const capacity = editingDriverCapacity.trim()
      ? Number(editingDriverCapacity)
      : null;

    if (!name) return;
    if (capacity !== null && (!Number.isSafeInteger(capacity) || capacity < 1)) {
      alert("La capacidad debe ser un número entero mayor que cero.");
      return;
    }
    if (drivers.some(driver =>
      driver.id !== editingDriverId &&
      driver.name.trim().toLowerCase() === name.toLowerCase()
    )) {
      alert("Ya existe un repartidor con ese nombre.");
      return;
    }

    setDrivers(old => old.map(driver =>
      driver.id === editingDriverId
        ? {
            ...driver,
            name,
            phone: editingDriverPhone.trim(),
            vehicle: editingDriverVehicle.trim(),
            plate: editingDriverPlate.trim().toUpperCase(),
            capacity,
            schedule: editingDriverSchedule.trim()
          }
        : driver
    ));
    setEditingDriverId("");
  }

  function toggleDriverActive(driver) {
    const activeRoutes = routes.filter(route =>
      route.driverId === driver.id &&
      getRouteItems(route).some(pkg => pkg.status !== "Entregado")
    );

    if (driver.active !== false && activeRoutes.length) {
      alert(`Reasigná primero los ${activeRoutes.length} recorridos con entregas pendientes.`);
      return;
    }

    setDrivers(old => old.map(item =>
      item.id === driver.id
        ? { ...item, active: item.active === false }
        : item
    ));
  }

  function driverExceedsCapacity(driver) {
    const capacity = Number(driver.capacity);
    return capacity > 0 && routes.some(route =>
      route.driverId === driver.id &&
      getRouteItems(route).filter(pkg => pkg.status !== "Entregado").length > capacity
    );
  }

  function transferRoute(routeId, targetDriverId) {
    const route = routes.find(item => item.id === routeId);
    const targetDriver = activeDrivers.find(driver => driver.id === targetDriverId);

    if (!route || !targetDriver || route.driverId === targetDriver.id) return;

    const routeItems = getRouteItems(route);
    const pendingCount = routeItems.filter(pkg => pkg.status !== "Entregado").length;
    if (!pendingCount) {
      alert("Este recorrido ya está completado y no se puede transferir.");
      return;
    }

    if (targetDriver.capacity > 0 && pendingCount > targetDriver.capacity) {
      alert(`El recorrido tiene ${pendingCount} paquetes pendientes y la capacidad de ${targetDriver.name} es ${targetDriver.capacity}.`);
      return;
    }

    const currentDriver = drivers.find(driver => driver.id === route.driverId);
    if (!window.confirm(`¿Transferir “${route.name}” de ${currentDriver?.name || "Sin repartidor"} a ${targetDriver.name}?`)) {
      return;
    }

    setRoutes(old => old.map(item =>
      item.id === routeId ? { ...item, driverId: targetDriver.id } : item
    ));
    setRouteTransferTargets(old => ({ ...old, [routeId]: "" }));
  }

  function addClient(e) {
    e.preventDefault();

    if (!clientName.trim()) return;

    setClients(old => [
      ...old,
      {
        id: makeId(),
        name: clientName.trim()
      }
    ]);

    setClientName("");
  }

  function addRoute(e) {
    e.preventDefault();

    if (!routeName.trim() || !routeDriver) {
      alert("Ingresá el nombre y seleccioná un repartidor.");
      return;
    }

    if (!activeDrivers.some(driver => driver.id === routeDriver)) {
      alert("Seleccioná un repartidor activo.");
      return;
    }

    const id = makeId();

    setRoutes(old => [
      ...old,
      {
        id,
        created_at: new Date().toISOString(),
        name: routeName.trim(),
        driverId: routeDriver,
        packageIds: []
      }
    ]);

    setRouteName("");
    setRouteDriver("");

    setSelectedRouteId(id);
    setRoutePage("detail");
  }

  function handleMapAreaSelection(packageIds) {
    if (!packageIds.length) {
      setMapMessage(`Esta área no agregó paquetes nuevos. Seguís con ${mapAreaPackageIds.length} seleccionado(s).`);
      return;
    }
    const nextBatches = [...mapAreaSelectionBatches, packageIds];
    const accumulatedIds = [...new Set(nextBatches.flat())];
    const addedCount = accumulatedIds.length - mapAreaPackageIds.length;
    setMapAreaSelectionBatches(nextBatches);
    setMapAreaPackageIds(accumulatedIds);
    setMapAreaDriverId(current => activeDrivers.some(driver => driver.id === current)
      ? current
      : activeDrivers[0]?.id || "");
    setMapMessage(addedCount
      ? `Agregaste ${addedCount} paquete(s). Total seleccionado: ${accumulatedIds.length}. Podés seguir dibujando sin volver a activar la herramienta.`
      : `Este grupo ya estaba seleccionado. El total sigue en ${accumulatedIds.length}.`);
  }

  function undoMapAreaSelection() {
    const nextBatches = mapAreaSelectionBatches.slice(0, -1);
    const remainingIds = [...new Set(nextBatches.flat())];
    setMapAreaSelectionBatches(nextBatches);
    setMapAreaPackageIds(remainingIds);
    setMapAreaUndoKey(value => value + 1);
    setMapMessage(`Deshiciste el último grupo. Quedan ${remainingIds.length} paquete(s) seleccionado(s).`);
  }

  function clearMapAreaSelection() {
    setMapAreaSelectionActive(false);
    setMapAreaPackageIds([]);
    setMapAreaSelectionBatches([]);
    setMapAreaRouteName("");
    setMapAreaResetKey(value => value + 1);
    setMapMessage("");
  }

  function createRouteFromMapSelection() {
    if (mapCourierShiftsLoading) {
      setMapMessage("Esperá a que cargue el estado de las jornadas antes de asignar paquetes.");
      return;
    }
    if (mapCourierShiftsError) {
      setMapMessage(`No se pudo comprobar si el repartidor tiene un recorrido activo: ${mapCourierShiftsError}`);
      return;
    }
    const driver = activeDrivers.find(item => item.id === mapAreaDriverId);
    const selected = mapSelectablePackages.filter(pkg => mapAreaPackageIds.includes(pkg.id));
    const activeRoute = getActiveMapRoute(driver?.id);
    if (!driver) {
      setMapMessage("Seleccioná un repartidor activo para continuar.");
      return;
    }
    if (!selected.length) {
      setMapMessage("La selección ya no tiene paquetes disponibles. Dibujá el área nuevamente.");
      setMapAreaPackageIds([]);
      return;
    }
    const currentRoutePackages = activeRoute ? getRouteItems(activeRoute) : [];
    const selectedIds = new Set(selected.map(pkg => pkg.id));
    const additionalPackages = selected.filter(pkg => !currentRoutePackages.some(routePkg => routePkg.id === pkg.id));
    if (!additionalPackages.length) {
      setMapMessage(`Los paquetes seleccionados ya están en el recorrido activo “${activeRoute?.name || ""}”.`);
      return;
    }
    const routeLoad = currentRoutePackages.filter(pkg => pkg.status !== "Entregado" && !selectedIds.has(pkg.id)).length + selected.filter(pkg => pkg.status !== "Entregado").length;
    if (driver.capacity > 0 && routeLoad > driver.capacity) {
      setMapMessage(`El recorrido quedaría con ${routeLoad} paquetes y supera la capacidad de ${driver.name} (${driver.capacity}).`);
      return;
    }

    const routeName = activeRoute?.name || mapAreaRouteName.trim() || `Recorrido ${new Date().toLocaleDateString("es-AR")}`;
    const routeId = activeRoute?.id || makeId();
    setRoutes(old => {
      const updated = old.map(route => {
        const affected = route.id === routeId || route.packageIds?.some(id => selectedIds.has(id)) || selected.some(pkg => pkg.routeId === route.id);
        if (!affected) return route;
        const packageIds = route.id === routeId
          ? [...new Set([...getRouteItems(activeRoute).map(pkg => pkg.id), ...(route.packageIds || []), ...selected.map(pkg => pkg.id)])]
          : (route.packageIds || []).filter(id => !selectedIds.has(id));
        return { ...route, packageIds, optimized: false, geometry: null, distance: null, duration: null };
      });
      return activeRoute
        ? updated
        : [...updated, { id: routeId, created_at: new Date().toISOString(), name: routeName, driverId: driver.id, packageIds: [...selectedIds] }];
    });
    setPackages(old => old.map(pkg => selected.some(item => item.id === pkg.id) ? { ...pkg, routeId } : pkg));
    setMapAreaSelectionActive(false);
    setSelectedRouteId("");
    setMapAreaPackageIds([]);
    setMapAreaSelectionBatches([]);
    setMapAreaRouteName("");
    setMapAreaResetKey(value => value + 1);
    setMapMessage(activeRoute
      ? `Se agregaron ${additionalPackages.length} paquete(s) al recorrido “${routeName}” de ${driver.name}.`
      : `Se creó el recorrido “${routeName}” para ${driver.name} con ${selected.length} paquete(s).`);
  }

  function togglePackageSelection(routeId, packageId) {
    setSelectedPackagesByRoute(old => {
      const current = old[routeId] || [];

      const updated = current.includes(packageId)
        ? current.filter(id => id !== packageId)
        : [...current, packageId];

      return {
        ...old,
        [routeId]: updated
      };
    });
  }

  // AGREGAR PAQUETES AL RECORRIDO
  function addPackagesToRoute(routeId) {
    const selectedIds =
      selectedPackagesByRoute[routeId] || [];

    const validIds = availablePackages
      .filter(p => selectedIds.includes(p.id))
      .map(p => p.id);

    if (!validIds.length) {
      alert("Seleccioná paquetes disponibles.");
      return;
    }

    const targetRoute = routes.find(route => route.id === routeId);
    const assignedDriver = drivers.find(driver => driver.id === targetRoute?.driverId);
    const currentPending = targetRoute
      ? getRouteItems(targetRoute).filter(pkg => pkg.status !== "Entregado").length
      : 0;
    const nextPending = currentPending + validIds.length;

    if (assignedDriver?.capacity > 0 && nextPending > assignedDriver.capacity) {
      alert(`La ruta quedaría con ${nextPending} paquetes pendientes y la capacidad de ${assignedDriver.name} es ${assignedDriver.capacity}.`);
      return;
    }

    setRoutes(old =>
      old.map(route =>
        route.id !== routeId
          ? route
          : {
              ...route,
              packageIds: [
                ...new Set([
                  ...(route.packageIds || []),
                  ...validIds
                ])
              ],
              optimized: false,
              geometry: null,
              distance: null,
              duration: null
            }
      )
    );

    setPackages(old =>
      old.map(p =>
        validIds.includes(p.id)
          ? { ...p, routeId }
          : p
      )
    );

    setSelectedPackagesByRoute(old => ({
      ...old,
      [routeId]: []
    }));

    discardProposal(routeId);

    alert(`${validIds.length} paquetes agregados correctamente.`);
  }

  // CREACIÓN AUTOMÁTICA DE RECORRIDOS POR ZONA
  function autoRoutes() {
    if (!availablePackages.length) {
      alert("No hay paquetes disponibles.");
      return;
    }

    const zones = {};

    availablePackages.forEach(p => {
      const zone =
        (p.zone || "").trim() || "Sin zona";

      if (!zones[zone]) zones[zone] = [];

      zones[zone].push(p.id);
    });

    const newRoutes = Object.entries(zones).map(
      ([zone, ids]) => ({
        id: makeId(),
        created_at: new Date().toISOString(),
        name: "Zona " + zone,
        driverId: "",
        packageIds: ids
      })
    );

    const assignments = {};

    newRoutes.forEach(route => {
      route.packageIds.forEach(id => {
        assignments[id] = route.id;
      });
    });

    setPackages(old =>
      old.map(p =>
        assignments[p.id]
          ? { ...p, routeId: assignments[p.id] }
          : p
      )
    );

    setRoutes(old => [...old, ...newRoutes]);

    alert(
      `Se crearon ${newRoutes.length} recorridos por zona. Ahora asigná un repartidor a cada uno.`
    );

    setRoutePage("list");
  }

  // UBICAR DEPÓSITO
  async function locateDepot() {
    if (
      Number.isFinite(depot?.lat) &&
      Number.isFinite(depot?.lon)
    ) {
      return depot;
    }

    const params = new URLSearchParams({
      format: "jsonv2",
      limit: "1",
      countrycodes: "ar",
      q: DEPOT_ADDRESS
    });

    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?${params}`,
      {
        headers: {
          Accept: "application/json",
          "Accept-Language": "es"
        }
      }
    );

    if (!response.ok) {
      throw new Error("No se pudo localizar el depósito.");
    }

    const data = await response.json();

    if (!data.length) {
      throw new Error("No se encontró el depósito.");
    }

    const location = {
      lat: Number(data[0].lat),
      lon: Number(data[0].lon)
    };

    if (
      !Number.isFinite(location.lat) ||
      !Number.isFinite(location.lon)
    ) {
      throw new Error("La ubicación del depósito no es válida.");
    }

    setDepot(location);
    return location;
  }

  // UBICAR PAQUETES SIN COORDENADAS
  async function locatePackages() {
    const toLocate = packages.filter(
      p =>
        p.address &&
        (!Number.isFinite(p.lat) || !Number.isFinite(p.lon))
    );

    if (!toLocate.length) {
      setMapMessage("Todos los paquetes ya están ubicados.");
      return;
    }

    setLocating(true);
    setMapMessage("Iniciando búsqueda de direcciones...");

    let success = 0;
    let failed = 0;

    const results = {};

    for (let i = 0; i < toLocate.length; i++) {
      const p = toLocate[i];

      const address = [
        p.address,
        p.zone,
        "Córdoba, Argentina"
      ].filter(Boolean).join(", ");

      try {
        const params = new URLSearchParams({
          format: "jsonv2",
          limit: "1",
          countrycodes: "ar",
          q: address
        });

        const response = await fetch(
          `https://nominatim.openstreetmap.org/search?${params}`,
          {
            headers: {
              Accept: "application/json",
              "Accept-Language": "es"
            }
          }
        );

        if (!response.ok) {
          throw new Error("Error de ubicación.");
        }

        const data = await response.json();

        if (data.length) {
          const lat = Number(data[0].lat);
          const lon = Number(data[0].lon);

          if (
            Number.isFinite(lat) &&
            Number.isFinite(lon)
          ) {
            results[p.id] = { lat, lon };
            success++;
          } else {
            failed++;
          }
        } else {
          failed++;
        }
      } catch {
        failed++;
      }

      setMapMessage(
        `Procesando ${i + 1} de ${toLocate.length} direcciones...`
      );

      if (i < toLocate.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 1100));
      }
    }

    invalidateRoutesForPackages(Object.keys(results));

    setPackages(old =>
      old.map(p =>
        results[p.id]
          ? { ...p, ...results[p.id] }
          : p
      )
    );

    setLocating(false);

    setMapMessage(
      `Proceso terminado: ${success} ubicados y ${failed} sin ubicación.`
    );
  }

  // OPTIMIZAR RECORRIDO
  async function optimizeRoute(route) {
    if (!activeDrivers.some(driver => driver.id === route.driverId)) {
      alert("Asigná un repartidor válido antes de optimizar el recorrido.");
      return;
    }

    const items = getRouteItems(route);

    if (!items.length) {
      alert("Este recorrido todavía no tiene paquetes.");
      return;
    }

    const notLocated = items.filter(
      p => !Number.isFinite(p.lat) || !Number.isFinite(p.lon)
    );

    if (notLocated.length) {
      alert(
        `Hay ${notLocated.length} paquetes sin ubicación. Primero ubicá sus direcciones.`
      );

      setSection("map");
      return;
    }

    setOptimizing(route.id);

    try {
      const start = await locateDepot();

      const coordinates = [
        `${start.lon},${start.lat}`,
        ...items.map(p => `${p.lon},${p.lat}`)
      ].join(";");

      const url =
        `https://router.project-osrm.org/trip/v1/driving/${coordinates}` +
        `?source=first&roundtrip=false&overview=full&geometries=geojson`;

      const response = await fetch(url);

      if (!response.ok) {
        throw new Error("No se pudo calcular el recorrido.");
      }

      const data = await response.json();

      if (
        data.code !== "Ok" ||
        !data.trips?.length ||
        !Array.isArray(data.waypoints) ||
        data.waypoints.length !== items.length + 1
      ) {
        throw new Error(
          "No se pudo generar una ruta válida. Revisá las direcciones de los paquetes."
        );
      }

      const orderedItems = data.waypoints
        .map((w, inputIndex) => ({
          inputIndex,
          waypointIndex: w.waypoint_index
        }))
        .filter(p =>
          p.inputIndex > 0 &&
          Number.isFinite(p.waypointIndex)
        )
        .sort((a, b) => a.waypointIndex - b.waypointIndex)
        .map(p => items[p.inputIndex - 1]);

      const waypointOrder = data.waypoints
        .map(waypoint => waypoint.waypoint_index)
        .sort((a, b) => a - b);

      if (
        orderedItems.length !== items.length ||
        waypointOrder.some((index, position) => index !== position)
      ) {
        throw new Error(
          "No se pudo ordenar correctamente todas las paradas."
        );
      }

      const trip = data.trips[0];

      if (
        !trip.geometry?.coordinates?.length ||
        !Number.isFinite(trip.distance) ||
        !Number.isFinite(trip.duration)
      ) {
        throw new Error("El recorrido calculado no es válido.");
      }

      const proposal = {
        packageIds: orderedItems.map(p => p.id),
        geometry: trip.geometry.coordinates.map(
          c => [c[1], c[0]]
        ),
        distance: trip.distance,
        duration: trip.duration,
        orderedItems
      };

      setProposals(old => ({
        ...old,
        [route.id]: proposal
      }));

      setSelectedRouteId(route.id);
    } catch (error) {
      alert(error.message || "No se pudo calcular el recorrido.");
    } finally {
      setOptimizing("");
    }
  }

  // CONFIRMAR PROPUESTA
  function confirmRoute(routeId) {
    const proposal = proposals[routeId];
    const route = routes.find(item => item.id === routeId);

    if (!proposal || !route) return;

    if (!route.driverId || !activeDrivers.some(driver => driver.id === route.driverId)) {
      alert("Asigná un repartidor activo antes de confirmar el recorrido.");
      return;
    }

    const assignedDriver = drivers.find(driver => driver.id === route.driverId);
    const pendingCount = proposal.packageIds.filter(id =>
      packages.find(pkg => pkg.id === id)?.status !== "Entregado"
    ).length;
    if (assignedDriver?.capacity > 0 && pendingCount > assignedDriver.capacity) {
      alert(`La ruta supera la capacidad de ${assignedDriver.name}. Ajustá los paquetes o asigná otro repartidor.`);
      return;
    }

    const currentItems = getRouteItems(route);
    const proposalIds = new Set(proposal.packageIds);
    if (
      proposalIds.size !== currentItems.length ||
      currentItems.some(item => !proposalIds.has(item.id))
    ) {
      discardProposal(routeId);
      alert("Los paquetes del recorrido cambiaron. Volvé a optimizarlo.");
      return;
    }

    setRoutes(old =>
      old.map(route =>
        route.id === routeId
          ? {
              ...route,
              packageIds: proposal.packageIds,
              geometry: proposal.geometry,
              distance: proposal.distance,
              duration: proposal.duration,
              optimized: true
            }
          : route
      )
    );

    setPackages(old =>
      old.map(p =>
        proposal.packageIds.includes(p.id)
          ? {
              ...p,
              routeId,
              status:
                p.status === "Entregado"
                  ? "Entregado"
                  : "En reparto"
            }
          : p
      )
    );

    discardProposal(routeId);

    alert("Recorrido confirmado correctamente.");
  }

  function removePackageFromRoute(route, packageId) {
    const item = packages.find(p => p.id === packageId);

    updatePackage(packageId, {
      routeId: "",
      status:
        item?.status === "Entregado"
          ? "Entregado"
          : "Pendiente"
    });

    setRoutes(old =>
      old.map(r =>
        r.id === route.id
          ? {
              ...r,
              packageIds: (r.packageIds || []).filter(
                id => id !== packageId
              ),
              optimized: false,
              geometry: null,
              distance: null,
              duration: null
            }
          : r
      )
    );

    discardProposal(route.id);
  }

  // ELIMINAR RECORRIDO Y LIBERAR SUS PAQUETES
  function deleteRoute(route) {
    if (
      !window.confirm(
        `¿Eliminar el recorrido "${route.name}"?`
      )
    ) return;

    const routePackageIds = new Set([
      ...(route.packageIds || []),
      ...packages
        .filter(p => p.routeId === route.id)
        .map(p => p.id)
    ]);

    setPackages(old =>
      old.map(p =>
        routePackageIds.has(p.id)
          ? {
              ...p,
              routeId: "",
              status:
                p.status === "Entregado"
                  ? "Entregado"
                  : "Pendiente"
            }
          : p
      )
    );

    setRoutes(old =>
      old.filter(r => r.id !== route.id)
    );

    discardProposal(route.id);

    setSelectedPackagesByRoute(old => {
      const updated = { ...old };
      delete updated[route.id];
      return updated;
    });

    setSelectedRouteId("");
    setRoutePage("list");
  }

  const panelStyle = {
    background: "#182435",
    border: "1px solid #293b52",
    borderRadius: "13px",
    padding: "22px",
    marginBottom: "18px"
  };

  const buttonStyle = (color = C.blue) => ({
    background: color,
    color: "#fff",
    border: "none",
    borderRadius: "9px",
    padding: "12px 18px",
    fontWeight: 700,
    cursor: "pointer",
    marginTop: "8px"
  });

  const inputStyle = {
    width: "100%",
    padding: "12px",
    borderRadius: "8px",
    border: "1px solid #354963",
    background: "#101b2a",
    color: "#fff",
    marginTop: "7px",
    marginBottom: "12px"
  };

  const badgeStyle = color => ({
    display: "inline-block",
    background: `${color}25`,
    color,
    border: `1px solid ${color}70`,
    padding: "5px 10px",
    borderRadius: "20px",
    fontSize: "12px",
    fontWeight: 700
  });

  const menu = [
    { id: "dashboard", icon: "▦", label: "Panel principal", color: C.blue },
    { id: "packages", icon: "▣", label: "Paquetes", color: C.blue },
    { id: "routes", icon: "⌖", label: "Recorridos", color: C.green },
    { id: "map", icon: "🌎", label: "Mapa de entregas", color: C.purple },
    { id: "drivers", icon: "♙", label: "Repartidores", color: C.yellow },
    { id: "profiles", icon: "♙", label: "Perfiles", color: C.blue },
    { id: "clients", icon: "♧", label: "Clientes", color: C.orange }
  ];

  const pageTitle = menu.find(
    item => item.id === section
  )?.label;

  if (courierPreview) {
    return <CourierApp profile={{ role: "courier", driver_id: "demo-courier", email: "repartidor.demo@logistica-pro.local" }} demoMode onSignOut={() => setCourierPreview(false)}/>;
  }

  if (!workspaceReady) {
    return (
      <main className="auth-shell">
        <section className="auth-card auth-message">
          <div className="auth-brand"><span>LP</span><div><strong>LOGÍSTICA PRO</strong><small>Datos compartidos</small></div></div>
          <h1>{workspaceError ? "No se pudieron cargar los datos" : "Conectando con la nube…"}</h1>
          <p>{workspaceError || "Estamos cargando los paquetes, repartidores y recorridos."}</p>
          <button className="auth-back" onClick={() => setCourierPreview(true)}>Probar vista reparto</button>
          {workspaceError && <button className="auth-submit" onClick={() => window.location.reload()}>Reintentar</button>}
        </section>
      </main>
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">LP</div>
          <div>
            <h2>LOGÍSTICA <span>PRO</span></h2>
            <small>GESTIÓN DE DISTRIBUCIÓN</small>
          </div>
        </div>

        <div className="menu-title">MENÚ PRINCIPAL</div>

        <nav>
          {menu.map(item => (
            <button
              key={item.id}
              className={`nav-item ${section === item.id ? "active" : ""}`}
              onClick={() => goToSection(item.id)}
              style={section === item.id ? {
                borderLeft: `4px solid ${item.color}`,
                background: `${item.color}22`
              } : {}}
            >
              <span className="nav-icon" style={{ color: item.color }}>
                {item.icon}
              </span>
              {item.label}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="online-dot"></div>
          <span>Sistema operativo</span>
        </div>
        <button type="button" className="sidebar-logout" onClick={onSignOut} aria-label="Cerrar sesión" title="Cerrar sesión">
          <span aria-hidden="true">↪</span><span>Cerrar sesión</span>
        </button>
      </aside>

      <main className="main">
        <header className="topbar">
          {section !== "profiles" && section !== "drivers" && <div>
            <div className="breadcrumb">
              LOGÍSTICA PRO / ADMINISTRACIÓN
            </div>
            <h1>{pageTitle}</h1>
          </div>}

          <div className="admin">
            <div className="admin-avatar">AD</div>
            <div>
              <strong>Administrador</strong>
              <small>Panel de control</small>
            </div>
            {section !== "profiles" && section !== "drivers" && section !== "dashboard" && section !== "packages" && section !== "routes" && section !== "clients" && <>
              <button type="button" className="driver-action-secondary" onClick={() => setCourierPreview(true)}>Probar vista reparto</button>
            </>}
          </div>
        </header>

        {workspaceError && <div className="panel" role="alert" style={{ borderColor: C.red, color: "#ff9999", marginTop: "-12px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
          <span>Error de sincronización: {workspaceError}</span>
          <button type="button" style={buttonStyle(C.orange)} onClick={retryWorkspaceSync}>Reintentar guardado</button>
        </div>}

        {section === "dashboard" && (
          <>
            <div className="welcome">
              <div>
                <h2>Bienvenido a LOGÍSTICA PRO</h2>
                <p>Controlá tus operaciones de distribución desde un solo lugar.</p>
              </div>

              <button
                className="primary-button"
                onClick={() => setSection("packages")}
              >
                + Nuevo paquete
              </button>
            </div>

            <div className="stats">
              <Stat title="Total de paquetes" value={packages.length} icon="▣" color={C.blue} onClick={() => setDashboardFilter("Todos")}/>
              <Stat title="Entregados" value={delivered} icon="✓" color={C.green} onClick={() => setDashboardFilter("Entregado")}/>
              <Stat title="No entregados" value={packages.length - delivered} icon="!" color={C.red} onClick={() => setDashboardFilter("No entregados")}/>
              <Stat title="En reparto" value={inRoute} icon="🚚" color={C.purple} onClick={() => setDashboardFilter("En reparto")}/>
            </div>

            {dashboardFilter && (
              <div className="panel" style={{ marginTop: "20px" }}>
                <div style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "12px"
                }}>
                  <h3>
                    Paquetes: {dashboardFilter} ({dashboardPackages.length})
                  </h3>

                  <button
                    style={buttonStyle(C.red)}
                    onClick={() => setDashboardFilter("")}
                  >
                    ✕ Cerrar listado
                  </button>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Seguimiento</th>
                        <th>Destinatario</th>
                        <th>Dirección</th>
                        <th>Estado</th>
                        <th>Ubicación / Responsable</th>
                      </tr>
                    </thead>

                    <tbody>
                      {dashboardPackages.map(p => {
                        const location = getPackageLocation(p);

                        const statusColor =
                          p.status === "Entregado" ? C.green :
                          p.status === "En reparto" ? C.purple :
                          p.status === "Ausente" ? C.orange :
                          p.status === "Rechazado" ? C.red :
                          C.yellow;

                        return (
                          <tr key={p.id}>
                            <td>{p.tracking}</td>
                            <td>{p.recipient}</td>
                            <td>{p.address}</td>
                            <td>
                              <span style={badgeStyle(statusColor)}>
                                {p.status}
                              </span>
                            </td>
                            <td>
                              <span style={badgeStyle(location.color)}>
                                {location.name}
                              </span>
                              {location.route && (
                                <div style={{
                                  fontSize: "11px",
                                  marginTop: "5px",
                                  color: "#aabbd0"
                                }}>
                                  {location.route}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {!dashboardPackages.length && <Empty cols={5}/>}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

          </>
        )}

        {section === "packages" && (
          <>
            <div
              className="panel"
              style={{
                borderTop: `4px solid ${C.blue}`,
                background: "linear-gradient(120deg,#172c45,#182435)"
              }}
            >
              <h2 style={{ color: "#68a9ff" }}>
                🔎 Seguimiento de paquetes
              </h2>

              <p className="muted">
                Ingresá el código de seguimiento para consultar el estado y quién tiene el paquete.
              </p>

              <input
                style={{
                  ...inputStyle,
                  fontSize: "17px",
                  padding: "15px"
                }}
                placeholder="Ingresar código de seguimiento..."
                value={trackingSearch}
                onChange={e => setTrackingSearch(e.target.value)}
              />

              {trackingSearch.trim() && (() => {
                const found = findPackageByTracking(trackingSearch);

                if (!found) {
                  return (
                    <div style={{
                      background: "#42252b",
                      border: "1px solid #dc4545",
                      padding: "18px",
                      borderRadius: "10px",
                      marginTop: "12px"
                    }}>
                      <strong style={{ color: "#ff8585" }}>
                        Paquete no encontrado
                      </strong>
                      <p className="muted">
                        No existe ningún paquete registrado con ese código.
                      </p>
                    </div>
                  );
                }

                const location = getPackageLocation(found);

                const statusColor =
                  found.status === "Entregado" ? C.green :
                  found.status === "En reparto" ? C.blue :
                  found.status === "Ausente" ? C.orange :
                  found.status === "Rechazado" ? C.red :
                  C.yellow;

                return (
                  <div style={{
                    background: "#101e30",
                    border: `1px solid ${location.color}`,
                    borderRadius: "12px",
                    padding: "20px",
                    marginTop: "15px"
                  }}>
                    <div style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "12px"
                    }}>
                      <div>
                        <small className="muted">CÓDIGO DE SEGUIMIENTO</small>
                        <h2 style={{ margin: "5px 0" }}>
                          {found.tracking}
                        </h2>
                      </div>

                      <span style={badgeStyle(statusColor)}>
                        {found.status}
                      </span>
                    </div>

                    <div style={{
                      background: location.type === "Depósito"
                        ? "#49391c"
                        : "#173d36",
                      padding: "16px",
                      borderRadius: "10px",
                      margin: "18px 0"
                    }}>
                      <small style={{ color: "#aabbd0" }}>
                        UBICACIÓN / RESPONSABLE
                      </small>

                      <h2 style={{
                        color: location.color,
                        margin: "7px 0"
                      }}>
                        {location.type === "Depósito"
                          ? "🏢"
                          : location.type === "Entregado"
                            ? "✓"
                            : "🚚"}{" "}
                        {location.name}
                      </h2>

                      {location.route && (
                        <p style={{
                          margin: "5px 0 0",
                          color: "#c3d3e5"
                        }}>
                          Recorrido: {location.route}
                        </p>
                      )}
                    </div>

                    <div className="resource">
                      <span>Destinatario</span>
                      <strong>{found.recipient}</strong>
                    </div>
                    <div className="resource">
                      <span>Teléfono</span>
                      <strong>{found.phone || "No registrado"}</strong>
                    </div>
                    <div className="resource">
                      <span>Dirección</span>
                      <strong>{found.address}</strong>
                    </div>
                    <div className="resource">
                      <span>Zona</span>
                      <strong>{found.zone || "Sin zona"}</strong>
                    </div>
                    <div className="resource">
                      <span>Modalidad</span>
                      <strong>{found.modality}</strong>
                    </div>
                    {found.status === "Entregado" && <>
                      <div className="resource"><span>Recibió</span><strong>{found.receiver_name || found.recipient}{found.receiver_type ? ` · ${found.receiver_type}` : ""}</strong></div>
                      <div className="resource"><span>Documento</span><strong>{found.receiver_document || "No registrado"}</strong></div>
                      <div className="resource"><span>Fecha de entrega</span><strong>{found.delivery_attempted_at ? new Date(found.delivery_attempted_at).toLocaleString("es-AR") : "No registrada"}</strong></div>
                      <div className="resource"><span>Nota</span><strong>{found.delivery_note || "Sin observaciones"}</strong></div>
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "12px" }}>
                        {found.proof_photo_path && <button type="button" style={buttonStyle(C.blue)} onClick={() => openDeliveryProof(found.proof_photo_path)}>Ver fotografía</button>}
                      </div>
                    </>}
                  </div>
                );
              })()}
            </div>

            <div className="panel form-panel">
              <h3>Registrar nuevo paquete</h3>
              <p className="muted">
                Ingresá los datos del envío o escaneá la etiqueta.
              </p>

              <button
                type="button"
                onClick={() => setShowScanner(true)}
                style={{
                  ...buttonStyle(C.purple),
                  marginBottom: "18px"
                }}
              >
                📷 Escanear etiqueta con cámara
              </button>

              <form onSubmit={addPackage}>
                <div className="form-grid">
                  <Field label="Código de seguimiento" value={form.tracking} onChange={v => setForm({...form, tracking:v})}/>
                  <Field label="Destinatario" value={form.recipient} onChange={v => setForm({...form, recipient:v})}/>
                  <Field label="Teléfono" value={form.phone} onChange={v => setForm({...form, phone:v})} required={false}/>

                  <AddressField
                    value={form.address}
                    onChange={v => setForm(old => ({
                      ...old,
                      address: v,
                      lat: null,
                      lon: null
                    }))}
                    onSelect={suggestion => setForm(old => ({
                      ...old,
                      address: suggestion.address,
                      lat: suggestion.lat,
                      lon: suggestion.lon
                    }))}
                  />

                  <Field label="Barrio o zona" value={form.zone} onChange={v => setForm({...form, zone:v})} required={false}/>

                  <label>
                    Modalidad
                    <select
                      value={form.modality}
                      onChange={e => setForm({...form, modality:e.target.value})}
                    >
                      <option>Flex</option>
                      <option>Paquetería general</option>
                    </select>
                  </label>
                </div>

                <button className="primary-button">
                  Guardar paquete
                </button>
              </form>
            </div>

            {showScanner && (
              <PackageScanner
                onClose={() => setShowScanner(false)}
                onResult={handleScannerResult}
              />
            )}

            <div className="panel">
              <div className="package-list-header">
                <h3>Listado de paquetes ({filteredPackages.length}{packageTrackingFilter.trim() || packageStatusFilter !== "Todos" ? ` de ${packages.length}` : ""})</h3>
                <div className="package-tracking-filter">
                  <input type="search" aria-label="Filtrar por código de seguimiento" placeholder="Filtrar por código de seguimiento" value={packageTrackingFilter} onChange={event => setPackageTrackingFilter(event.target.value)}/>
                  <select aria-label="Filtrar paquetes por estado" value={packageStatusFilter} onChange={event => setPackageStatusFilter(event.target.value)}>
                    <option>Todos</option><option>Entregados</option><option>No entregados</option>
                  </select>
                  {(packageTrackingFilter || packageStatusFilter !== "Todos") && <button type="button" onClick={() => { setPackageTrackingFilter(""); setPackageStatusFilter("Todos"); }}>Limpiar</button>}
                </div>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Seguimiento</th>
                      <th>Destinatario</th>
                      <th>Dirección</th>
                      <th>Zona</th>
                      <th>Modalidad</th>
                      <th>Estado</th>
                      <th>Reasignar repartidor</th>
                      <th>Ubicación</th>
                      <th>Acciones</th>
                    </tr>
                  </thead>

                  <tbody>
                    {filteredPackages.map(p => {
                      const location = getPackageLocation(p);
                      const assignedRoute = routes.find(route => route.id === p.routeId || (route.packageIds || []).includes(p.id));
                      const assignedDriver = drivers.find(driver => driver.id === assignedRoute?.driverId);

                      return (
                        <tr key={p.id}>
                          <td>{p.tracking}</td>
                          <td>{p.recipient}</td>
                          <td>{p.address}</td>
                          <td>{p.zone}</td>
                          <td>{p.modality}</td>
                          <td><span style={badgeStyle(p.status === "Entregado" ? C.green : C.yellow)}>{p.status || "Pendiente"}</span></td>
                          <td>
                            <div className="package-courier-cell">
                              <button type="button" className="package-courier-chip" disabled={p.status === "Entregado"} aria-expanded={packageReassignmentOpenId === p.id} aria-label={p.status === "Entregado" ? assignedDriver?.name || "Sin asignar" : `Cambiar repartidor de ${p.tracking}`} onClick={() => setPackageReassignmentOpenId(current => current === p.id ? "" : p.id)}>
                                <span className="package-courier-avatar">{assignedDriver?.name?.trim().charAt(0).toUpperCase() || "?"}</span>
                                <strong>{assignedDriver?.name || "Sin asignar"}</strong>
                                {p.status !== "Entregado" && <span className="package-courier-chevron">{packageReassignmentOpenId === p.id ? "^" : "v"}</span>}
                              </button>
                              {p.status !== "Entregado" && packageReassignmentOpenId === p.id && <div className="package-courier-options" role="menu" aria-label="Repartidores activos">
                                {activeDrivers.filter(driver => driver.id !== assignedDriver?.id).map(driver => <button type="button" role="menuitem" key={driver.id} onClick={() => reassignPackage(p, driver.id)}><span className="package-courier-option-avatar">{driver.name?.trim().charAt(0).toUpperCase() || "?"}</span>{driver.name}</button>)}
                                {!activeDrivers.some(driver => driver.id !== assignedDriver?.id) && <small>No hay otros repartidores activos.</small>}
                              </div>}
                            </div>
                          </td>
                          <td>
                            <span style={badgeStyle(location.color)}>
                              {location.name}
                            </span>
                          </td>
                          <td>
                            <button
                              type="button"
                              style={{
                                ...buttonStyle(C.red),
                                marginTop: 0,
                                padding: "8px 12px",
                                whiteSpace: "nowrap"
                              }}
                              onClick={() => deletePackage(p)}
                            >
                              🗑 Eliminar
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {!filteredPackages.length && <tr><td colSpan={9} style={{ padding: "20px", textAlign: "center", color: "#718096" }}>{packageTrackingFilter.trim() ? "No hay paquetes con ese código de seguimiento." : "Todavía no hay paquetes registrados."}</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {section === "drivers" && (
          <>
            <div className="driver-heading">
              <div>
                <h2>Equipo de reparto</h2>
                <p className="muted">Administrá disponibilidad y carga de trabajo desde un solo lugar.</p>
              </div>
              <div className="driver-summary">
                <span><strong>{activeDrivers.length}</strong> activos</span>
                <span><strong>{drivers.length - activeDrivers.length}</strong> inactivos</span>
                <span><strong>{routes.filter(route => getRouteItems(route).some(pkg => pkg.status !== "Entregado")).length}</strong> rutas abiertas</span>
              </div>
            </div>

            <section className="panel courier-access-panel">
              <h3>Acceso móvil del repartidor</h3>
              <p className="muted">Primero invitá su correo desde Supabase: <strong>Authentication → Users → Add user → Send invitation</strong>. Cuando acepte, vinculá aquí ese correo con su ficha.</p>
              <form onSubmit={linkCourierAccount}>
                <div className="form-grid">
                  <label>Correo de la cuenta invitada<input type="email" required value={courierAccessEmail} onChange={e => setCourierAccessEmail(e.target.value)} placeholder="repartidor@correo.com"/></label>
                  <label>Ficha de repartidor<select required value={courierAccessDriverId} onChange={e => setCourierAccessDriverId(e.target.value)}>
                    <option value="">Seleccionar repartidor activo</option>
                    {activeDrivers.map(driver => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                  </select></label>
                </div>
                {courierAccessMessage && <p className={courierAccessMessage.startsWith("Acceso vinculado") ? "courier-access-success" : "auth-error"} role="status">{courierAccessMessage}</p>}
                <button className="primary-button" type="submit" disabled={linkingCourier || !activeDrivers.length}>{linkingCourier ? "Vinculando…" : "Vincular cuenta al repartidor"}</button>
              </form>
            </section>

            <div className="driver-directory">
              <details className="panel driver-form-panel driver-add-panel">
                <summary className="driver-add-summary"><span>Agregar repartidor</span><span aria-hidden="true">+</span></summary>
                <div className="driver-add-content">
                  <p className="muted">Registrá a una persona para poder asignarle recorridos.</p>
                  <form onSubmit={addDriver}>
                    <Field label="Nombre y apellido" value={driverName} onChange={setDriverName}/>
                    <Field label="Teléfono (opcional)" value={driverPhone} onChange={setDriverPhone} required={false}/>
                    <Field label="Vehículo (opcional)" value={driverVehicle} onChange={setDriverVehicle} required={false}/>
                    <Field label="Patente (opcional)" value={driverPlate} onChange={setDriverPlate} required={false}/>
                    <button className="primary-button" type="submit">+ Registrar repartidor</button>
                  </form>
                </div>
              </details>

              <section className="panel driver-list-panel">
                <div className="driver-list-heading">
                  <div>
                    <h3>Repartidores</h3>
                    <p className="muted">{drivers.length} registrados</p>
                  </div>
                  <div className="driver-filters">
                    <input
                      type="search"
                      aria-label="Buscar repartidor"
                      placeholder="Buscar por nombre o teléfono"
                      value={driverSearch}
                      onChange={e => setDriverSearch(e.target.value)}
                    />
                    <select aria-label="Filtrar repartidores" value={driverFilter} onChange={e => setDriverFilter(e.target.value)}>
                      <option value="all">Todos</option>
                      <option value="active">Activos</option>
                      <option value="inactive">Inactivos</option>
                      <option value="with-routes">Con rutas abiertas</option>
                      <option value="over-capacity">Sobre capacidad</option>
                    </select>
                  </div>
                </div>

                <div className="driver-card-grid">
                  {drivers
                    .filter(driver => {
                      const query = driverSearch.trim().toLowerCase();
                      const matchesSearch = !query ||
                        driver.name.toLowerCase().includes(query) ||
                        (driver.phone || "").toLowerCase().includes(query) ||
                        (driver.vehicle || "").toLowerCase().includes(query) ||
                        (driver.plate || "").toLowerCase().includes(query);
                      const matchesFilter = driverFilter === "all" ||
                        (driverFilter === "active" && driver.active !== false) ||
                        (driverFilter === "inactive" && driver.active === false) ||
                        (driverFilter === "with-routes" && routes.some(route =>
                          route.driverId === driver.id &&
                          getRouteItems(route).some(pkg => pkg.status !== "Entregado")
                        )) ||
                        (driverFilter === "over-capacity" && driverExceedsCapacity(driver));
                      return matchesSearch && matchesFilter;
                    })
                    .sort((a, b) =>
                      routes.filter(route => route.driverId === b.id).length -
                      routes.filter(route => route.driverId === a.id).length
                    )
                    .map(driver => {
                      const driverRoutes = routes.filter(route => route.driverId === driver.id);
                      const openRoutes = driverRoutes.filter(route =>
                        getRouteItems(route).some(pkg => pkg.status !== "Entregado")
                      );
                      const assignedPackages = [...new Map(
                        driverRoutes.flatMap(getRouteItems).map(pkg => [pkg.id, pkg])
                      ).values()];
                      const pendingPackages = assignedPackages.filter(pkg => pkg.status !== "Entregado").length;
                      const deliveredPackages = assignedPackages.filter(pkg => pkg.status === "Entregado").length;
                      const peakRouteLoad = Math.max(0, ...driverRoutes.map(route =>
                        getRouteItems(route).filter(pkg => pkg.status !== "Entregado").length
                      ));
                      const exceedsCapacity = driverExceedsCapacity(driver);

                      return (
                        <article className="driver-card" key={driver.id}>
                          {editingDriverId === driver.id ? (
                            <form onSubmit={saveDriver}>
                              <h3>Editar repartidor</h3>
                              <Field label="Nombre y apellido" value={editingDriverName} onChange={setEditingDriverName}/>
                              <Field label="Teléfono (opcional)" value={editingDriverPhone} onChange={setEditingDriverPhone} required={false}/>
                              <Field label="Vehículo (opcional)" value={editingDriverVehicle} onChange={setEditingDriverVehicle} required={false}/>
                              <Field label="Patente (opcional)" value={editingDriverPlate} onChange={setEditingDriverPlate} required={false}/>
                              <Field label="Máximo de paquetes por recorrido" type="number" min="1" value={editingDriverCapacity} onChange={setEditingDriverCapacity} required={false}/>
                              <Field label="Horario" value={editingDriverSchedule} onChange={setEditingDriverSchedule} required={false}/>
                              <div className="driver-actions">
                                <button className="primary-button" type="submit">Guardar</button>
                                <button className="text-button" type="button" onClick={() => setEditingDriverId("")}>Cancelar</button>
                              </div>
                            </form>
                          ) : (
                            <>
                              <div className="driver-card-top">
                                <div className="driver-identity">
                                  <span className="driver-avatar" aria-hidden="true">{driver.name.trim().charAt(0).toUpperCase()}</span>
                                  <div>
                                    <h3>{driver.name}</h3>
                                    {driver.phone
                                      ? <a href={`tel:${driver.phone}`} className="driver-phone">{driver.phone}</a>
                                      : <span className="driver-phone">Sin teléfono</span>}
                                    {(driver.vehicle || driver.plate) && (
                                      <div className="driver-vehicle">
                                        {[driver.vehicle, driver.plate].filter(Boolean).join(" · ")}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <span className={`driver-status ${driver.active === false ? "is-inactive" : "is-active"}`}>
                                  {driver.active === false ? "Inactivo" : "Activo"}
                                </span>
                              </div>

                              <div className="driver-metrics">
                                <div><strong>{openRoutes.length}</strong><span>Rutas abiertas</span></div>
                                <div><strong>{pendingPackages}</strong><span>Por entregar</span></div>
                                <div><strong>{deliveredPackages}</strong><span>Entregados</span></div>
                              </div>

                              {driver.capacity > 0 && (
                                <div className={`driver-capacity ${exceedsCapacity ? "over-capacity" : ""}`}>
                                  Mayor carga por ruta: {peakRouteLoad} / {driver.capacity} paquetes
                                  {exceedsCapacity && <strong> · Una ruta supera la capacidad</strong>}
                                </div>
                              )}

                              {driverRoutes.length > 0 && (
                                <div className="driver-route-list">
                                  <strong>Recorridos asignados</strong>
                                  {(expandedDriverRoutes[driver.id] ? driverRoutes : driverRoutes.slice(0, 3)).map(route => {
                                    const routePackages = getRouteItems(route);
                                    const routePending = routePackages.filter(pkg => pkg.status !== "Entregado").length;
                                    return (
                                      <div className="driver-route-item" key={route.id}>
                                        <button
                                          type="button"
                                          className="driver-route-open"
                                          onClick={() => {
                                            setSelectedRouteId(route.id);
                                            setRoutePage("detail");
                                            setSection("routes");
                                          }}
                                        >
                                          <span>{route.name}</span>
                                          <small>{routePending ? `${routePending} pendientes` : "Completado"}</small>
                                        </button>
                                        {routePending > 0 && (
                                          <div className="driver-route-transfer">
                                            <select
                                              aria-label={`Transferir ${route.name} a otro repartidor`}
                                              value={routeTransferTargets[route.id] || ""}
                                              onChange={e => setRouteTransferTargets(old => ({
                                                ...old,
                                                [route.id]: e.target.value
                                              }))}
                                              disabled={activeDrivers.filter(item => item.id !== driver.id).length === 0}
                                            >
                                              <option value="">Pasar ruta a...</option>
                                              {activeDrivers.filter(item => item.id !== driver.id).map(item => (
                                                <option key={item.id} value={item.id}>{item.name}</option>
                                              ))}
                                            </select>
                                            <button
                                              type="button"
                                              disabled={!activeDrivers.some(item =>
                                                item.id === routeTransferTargets[route.id] && item.id !== driver.id
                                              )}
                                              onClick={() => transferRoute(route.id, routeTransferTargets[route.id])}
                                            >
                                              Transferir
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                  {driverRoutes.length > 3 && (
                                    <button
                                      type="button"
                                      className="driver-route-more"
                                      onClick={() => setExpandedDriverRoutes(old => ({
                                        ...old,
                                        [driver.id]: !old[driver.id]
                                      }))}
                                    >
                                      {expandedDriverRoutes[driver.id]
                                        ? "Mostrar menos recorridos"
                                        : `Mostrar ${driverRoutes.length - 3} recorridos más`}
                                    </button>
                                  )}
                                </div>
                              )}

                              <div className="driver-actions">
                                <button type="button" className="driver-action-primary" onClick={() => startEditingDriver(driver)}>Editar datos</button>
                                <button
                                  type="button"
                                  className="driver-action-secondary"
                                  onClick={() => {
                                    setSection("routes");
                                    setRoutePage("list");
                                  }}
                                >
                                  Ver recorridos
                                </button>
                                <button
                                  type="button"
                                  className="driver-action-link"
                                  onClick={() => toggleDriverActive(driver)}
                                >
                                  {driver.active === false ? "Reactivar" : "Desactivar"}
                                </button>
                              </div>
                            </>
                          )}
                        </article>
                      );
                    })}
                </div>

                {drivers.length === 0 && (
                  <div className="driver-empty">
                    <strong>Todavía no hay repartidores</strong>
                    <p className="muted">Agregá el primero desde el formulario.</p>
                  </div>
                )}
                {drivers.length > 0 && !drivers.some(driver => {
                  const query = driverSearch.trim().toLowerCase();
                  return (driverFilter === "all" ||
                    (driverFilter === "active" && driver.active !== false) ||
                    (driverFilter === "inactive" && driver.active === false) ||
                    (driverFilter === "with-routes" && routes.some(route =>
                      route.driverId === driver.id && getRouteItems(route).some(pkg => pkg.status !== "Entregado")
                    )) ||
                    (driverFilter === "over-capacity" && driverExceedsCapacity(driver))) &&
                    (!query || driver.name.toLowerCase().includes(query) ||
                      (driver.phone || "").toLowerCase().includes(query) ||
                      (driver.vehicle || "").toLowerCase().includes(query) ||
                      (driver.plate || "").toLowerCase().includes(query));
                }) && (
                  <div className="driver-empty"><strong>No hay resultados</strong><p className="muted">Probá con otro nombre o filtro.</p></div>
                )}
              </section>
            </div>
          </>
        )}

        {section === "profiles" && (
          <>
            <div className="driver-heading">
              <div><h2>Perfiles de repartidores</h2><p className="muted">Información guardada en cada perfil de la app de reparto.</p></div>
              <div className="driver-summary"><span><strong>{drivers.length}</strong> repartidores</span></div>
            </div>
            {drivers.length ? <div className="admin-courier-profiles">{drivers.map(driver => (
              <article className="admin-courier-profile" key={driver.id}>
                <header className="admin-courier-profile-header"><span className="admin-courier-profile-avatar">{(driver.name || "R").trim().charAt(0).toUpperCase()}</span><div><h3>{driver.name || "Repartidor"}</h3><span className={`admin-courier-profile-state ${driver.active === false ? "is-inactive" : "is-active"}`}>{driver.active === false ? "Inactivo" : "Activo"}</span></div></header>
                <div className="admin-courier-profile-fields">
                  {[ ["Correo", driver.account_email], ["Teléfono", driver.phone], ["Vehículo", driver.vehicle], ["Patente", driver.plate], ["Capacidad", driver.capacity ? `${driver.capacity} paquetes` : "Sin configurar"], ["Horarios", driver.schedule] ].map(([label, value]) => <div key={label}><small>{label}</small><strong>{value || "Sin configurar"}</strong></div>)}
                </div>
                {(() => {
                  const now = new Date();
                  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
                  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
                  const deliveredByPackage = new Map();
                  profileDeliveryEvents.filter(event => event.driver_id === driver.id && new Date(event.occurred_at) >= monthStart && new Date(event.occurred_at) < nextMonth).forEach(event => { if (!deliveredByPackage.has(event.package_id)) deliveredByPackage.set(event.package_id, event); });
                  const delivered = [...deliveredByPackage.values()];
                  const shifts = profileShiftSessions.filter(shift => shift.driver_id === driver.id);
                  return <section className="admin-courier-register">
                    <div className="admin-courier-register-heading"><div><span>ACTIVIDAD</span><h3>Registro de encomiendas</h3></div><div className="admin-courier-month-count"><small>Entregadas este mes</small><strong>{delivered.length}</strong></div></div>
                    {profileDeliveryLoading ? <p className="muted">Cargando registro…</p> : profileDeliveryError ? <p className="courier-access-error">{profileDeliveryError}</p> : <>
                      {shifts.length ? <details className="admin-courier-workdays-disclosure"><summary>Ver historial por día <span>{shifts.length} jornadas</span></summary><div className="admin-courier-workdays">{shifts.map(shift => {
                        const shiftStart = new Date(shift.started_at).getTime();
                        const shiftEnd = shift.ended_at ? new Date(shift.ended_at).getTime() : Date.now();
                        const shiftDelivered = profileDeliveryEvents.filter(event => event.driver_id === driver.id && new Date(event.occurred_at).getTime() >= shiftStart && new Date(event.occurred_at).getTime() <= shiftEnd);
                        const shiftCount = new Set(shiftDelivered.map(event => event.package_id)).size;
                        return <article key={shift.id}><div><small>Inicio</small><strong>{new Date(shift.started_at).toLocaleDateString("es-AR")} · {new Date(shift.started_at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}</strong></div><div><small>Finalización</small><strong>{shift.ended_at ? `${new Date(shift.ended_at).toLocaleDateString("es-AR")} · ${new Date(shift.ended_at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}` : "En curso"}</strong></div><div className="admin-courier-workday-total"><small>Encomiendas entregadas</small><strong>{shiftCount}</strong></div></article>;
                      })}</div></details> : <div className="courier-empty-card"><strong>Todavía no hay jornadas registradas</strong><p>Las jornadas finalizadas aparecerán acá automáticamente.</p></div>}
                    </>}
                  </section>;
                })()}
              </article>
            ))}</div> : <div className="panel"><strong>Todavía no hay repartidores</strong><p className="muted">Registralos en Repartidores para ver sus perfiles acá.</p></div>}
          </>
        )}
        {section === "clients" && (
          <>
            <div className="panel form-panel">
              <h3>Registrar cliente</h3>
              <form onSubmit={addClient}>
                <Field label="Nombre o razón social" value={clientName} onChange={setClientName}/>
                <button className="primary-button">Guardar cliente</button>
              </form>
            </div>

            <div className="panel">
              <h3>Clientes ({clients.length})</h3>
              {clients.map(c => (
                <div className="resource" key={c.id}>
                  <span>{c.name}</span>
                  <span className="status-badge">Activo</span>
                </div>
              ))}
              {!clients.length && (
                <p className="muted">No hay clientes registrados.</p>
              )}
            </div>
          </>
        )}

        {section === "routes" && (
          <>
            <div style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "10px",
              marginBottom: "22px"
            }}>
              <button
                style={buttonStyle(routePage === "center" ? C.blue : "#293b52")}
                onClick={() => setRoutePage("center")}
              >
                🏢 Centro de operaciones
              </button>

              <button
                style={buttonStyle(routePage === "create" ? C.green : "#293b52")}
                onClick={() => setRoutePage("create")}
              >
                + Crear recorrido
              </button>

              <button
                style={buttonStyle(routePage === "list" ? C.purple : "#293b52")}
                onClick={() => setRoutePage("list")}
              >
                🧭 Mis recorridos ({routes.length})
              </button>
            </div>

            {routePage === "center" && (
              <>
                <div style={{
                  ...panelStyle,
                  background: "linear-gradient(120deg,#173d36,#182b3c)",
                  borderLeft: `5px solid ${C.green}`
                }}>
                  <h2>Centro de operaciones</h2>
                  <p className="muted">
                    Administrá todos los recorridos y las operaciones de distribución.
                  </p>

                  <div className="stats">
                    <Stat title="Paquetes disponibles" value={availablePackages.length} icon="📦" color={C.blue}/>
                    <Stat title="Recorridos creados" value={routes.length} icon="🧭" color={C.green}/>
                    <Stat title="Repartidores" value={drivers.length} icon="🚚" color={C.yellow}/>
                    <Stat title="En reparto" value={inRoute} icon="📍" color={C.purple}/>
                  </div>
                </div>

                <div style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))",
                  gap: "16px"
                }}>
                  <button
                    onClick={() => setRoutePage("create")}
                    style={{
                      ...panelStyle,
                      borderTop: `4px solid ${C.green}`,
                      textAlign: "left",
                      cursor: "pointer",
                      color: "white"
                    }}
                  >
                    <div style={{ fontSize: "32px" }}>➕</div>
                    <h3>Crear un recorrido</h3>
                    <p className="muted">Crear un nuevo recorrido y asignarle un repartidor.</p>
                    <span style={{ color: "#54d69b" }}>Comenzar →</span>
                  </button>

                  <button
                    onClick={() => setRoutePage("list")}
                    style={{
                      ...panelStyle,
                      borderTop: `4px solid ${C.purple}`,
                      textAlign: "left",
                      cursor: "pointer",
                      color: "white"
                    }}
                  >
                    <div style={{ fontSize: "32px" }}>🧭</div>
                    <h3>Mis recorridos</h3>
                    <p className="muted">Consultar y administrar cada repartidor por separado.</p>
                    <span style={{ color: "#b48af0" }}>Ver recorridos →</span>
                  </button>

                  <button
                    onClick={() => goToSection("map")}
                    style={{
                      ...panelStyle,
                      borderTop: `4px solid ${C.blue}`,
                      textAlign: "left",
                      cursor: "pointer",
                      color: "white"
                    }}
                  >
                    <div style={{ fontSize: "32px" }}>🌎</div>
                    <h3>Mapa general</h3>
                    <p className="muted">Visualizar las ubicaciones de los paquetes.</p>
                    <span style={{ color: "#68a9ff" }}>Abrir mapa →</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!availablePackages.length}
                  onClick={autoRoutes}
                  style={{
                    ...panelStyle,
                    width: "100%",
                    borderTop: `4px solid ${C.yellow}`,
                    textAlign: "left",
                    cursor: availablePackages.length ? "pointer" : "not-allowed",
                    color: "white",
                    opacity: availablePackages.length ? 1 : .55
                  }}
                >
                  <h3>Crear recorridos por zona</h3>
                  <p className="muted">Agrupa los paquetes pendientes por zona para asignarles un repartidor después.</p>
                  <span style={{ color: "#ffd27a" }}>Agrupar {availablePackages.length} paquetes →</span>
                </button>
<div style={panelStyle}>
                  <h3>Últimos recorridos creados</h3>
                  {routes.slice(-5).reverse().map(r => {
                    const driver = drivers.find(d => d.id === r.driverId);

                    return (
                      <div className="resource" key={r.id}>
                        <div>
                          <strong>{r.name}</strong>
                          <br/>
                          <small>
                            {driver?.name || "Sin repartidor asignado"}
                            {" · "}
                            {getRouteItems(r).length} paquetes
                          </small>
                        </div>
                        <button style={buttonStyle(C.green)} onClick={() => openRoute(r.id)}>
                          Abrir →
                        </button>
                      </div>
                    );
                  })}
                  {!routes.length && <p className="muted">Todavía no hay recorridos creados.</p>}
                </div>
              </>
            )}

            {routePage === "create" && (
              <div style={{
                ...panelStyle,
                borderTop: `4px solid ${C.green}`
              }}>
                <button className="text-button" onClick={() => setRoutePage("center")}>
                  ← Volver al centro de operaciones
                </button>

                <h2 style={{ color: "#54d69b" }}>Crear un nuevo recorrido</h2>
                <p className="muted">Completá los datos para crear el recorrido de un repartidor.</p>

                <form onSubmit={addRoute}>
                  <label>
                    Nombre del recorrido
                    <input
                      style={inputStyle}
                      required
                      value={routeName}
                      onChange={e => setRouteName(e.target.value)}
                      placeholder="Ej. Zona Norte - Mañana"
                    />
                  </label>

                  <label>
                    Seleccionar repartidor
                    <select
                      style={inputStyle}
                      required
                      value={routeDriver}
                      onChange={e => setRouteDriver(e.target.value)}
                    >
                      <option value="">Seleccionar repartidor</option>
                      {activeDrivers.map(d => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  </label>

                  {!activeDrivers.length && (
                    <div style={{
                      padding: "14px",
                      background: "#49351b",
                      borderRadius: "9px",
                      color: "#ffd27a",
                      marginBottom: "15px"
                    }}>
                      No hay repartidores activos. Activá o registrá uno en la sección Repartidores.
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={!activeDrivers.length}
                    style={{
                      ...buttonStyle(C.green),
                      opacity: activeDrivers.length ? 1 : .5
                    }}
                  >
                    ✓ Crear recorrido
                  </button>
                </form>
              </div>
            )}

            {routePage === "list" && (
              <>
                <div style={panelStyle}>
                  <button className="text-button" onClick={() => setRoutePage("center")}>
                    ← Volver al centro de operaciones
                  </button>

                  <h2>Mis recorridos</h2>
                  <p className="muted">
                    Cada tarjeta corresponde a un recorrido y su repartidor. Entrá para administrar sus entregas.
                  </p>

                  <button style={buttonStyle(C.green)} onClick={() => setRoutePage("create")}>
                    + Crear nuevo recorrido
                  </button>
                </div>

                {routes.map(r => {
                  const driver = drivers.find(d => d.id === r.driverId);
                  const items = getRouteItems(r);

                  const routeDelivered = items.filter(p => p.status === "Entregado").length;
                  const routeInProgress = items.filter(p => p.status === "En reparto").length;

                  return (
                    <div key={r.id} style={{
                      ...panelStyle,
                      borderLeft: `5px solid ${r.optimized ? C.green : C.blue}`
                    }}>
                      <div style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "12px"
                      }}>
                        <div>
                          <span style={badgeStyle(r.optimized ? C.green : C.blue)}>
                            {r.optimized ? "CONFIRMADO" : "EN PREPARACIÓN"}
                          </span>
                          <h2 style={{ margin: "12px 0 5px" }}>{r.name}</h2>
                          <p className="muted">🚚 {driver?.name || "Sin repartidor asignado"}</p>
                        </div>

                        <div style={{ textAlign: "center" }}>
                          <div style={{
                            fontSize: "30px",
                            fontWeight: 800,
                            color: C.blue
                          }}>{items.length}</div>
                          <small>Paquetes</small>
                        </div>
                      </div>

                      <div className="stats">
                        <Stat title="Pendientes" value={items.filter(p => p.status === "Pendiente").length} icon="◷" color={C.yellow}/>
                        <Stat title="En reparto" value={routeInProgress} icon="🚚" color={C.blue}/>
                        <Stat title="Entregados" value={routeDelivered} icon="✓" color={C.green}/>
                      </div>

                      <button style={buttonStyle(C.blue)} onClick={() => openRoute(r.id)}>
                        Abrir y administrar recorrido →
                      </button>
                    </div>
                  );
                })}

                {!routes.length && (
                  <div style={{
                    ...panelStyle,
                    textAlign: "center",
                    padding: "40px"
                  }}>
                    <div style={{ fontSize: "45px" }}>🧭</div>
                    <h3>No hay recorridos creados</h3>
                    <p className="muted">Creá un recorrido para comenzar a organizar las entregas.</p>
                    <button style={buttonStyle(C.green)} onClick={() => setRoutePage("create")}>
                      + Crear primer recorrido
                    </button>
                  </div>
                )}
              </>
            )}

            {routePage === "detail" && selectedRoute && (
              <>
                {(() => {
                  const r = selectedRoute;
                  const driver = drivers.find(d => d.id === r.driverId);
                  const items = getRouteItems(r);
                  const proposal = proposals[r.id];
                  const selectedIds = selectedPackagesByRoute[r.id] || [];
                  const query = (searchPackage[r.id] || "").toLowerCase();
                  const zone = filterZone[r.id] || "";

                  const zones = [
                    ...new Set(availablePackages.map(p => p.zone).filter(Boolean))
                  ];

                  const filtered = availablePackages.filter(p =>
                    (
                      !query ||
                      (p.tracking || "").toLowerCase().includes(query) ||
                      (p.recipient || "").toLowerCase().includes(query) ||
                      (p.address || "").toLowerCase().includes(query)
                    ) &&
                    (!zone || p.zone === zone)
                  );

                  return (
                    <>
                      <div style={panelStyle}>
                        <button className="text-button" onClick={() => setRoutePage("list")}>
                          ← Volver a Mis recorridos
                        </button>

                        <div style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: "15px",
                          marginTop: "15px"
                        }}>
                          <div>
                            <span style={badgeStyle(C.green)}>RECORRIDO INDIVIDUAL</span>
                            <h1 style={{ margin: "12px 0" }}>{r.name}</h1>
                            <h3 style={{ color: "#83b7ff" }}>
                              🚚 {driver?.name || "Sin repartidor asignado"}
                            </h3>
                          </div>

                          <div style={{
                            textAlign: "center",
                            background: "#102c45",
                            borderRadius: "12px",
                            padding: "18px"
                          }}>
                            <div style={{
                              fontSize: "34px",
                              fontWeight: 800,
                              color: C.blue
                            }}>{items.length}</div>
                            <small>Paquetes asignados</small>
                          </div>
                        </div>

                        <label>
                          Asignar o reasignar repartidor
                          <select
                            style={inputStyle}
                            value={r.driverId || ""}
                            onChange={e => {
                              const driverId = e.target.value;
                              if (driverId && !activeDrivers.some(d => d.id === driverId)) return;

                              const targetDriver = drivers.find(d => d.id === driverId);
                              const pendingCount = items.filter(pkg => pkg.status !== "Entregado").length;
                              if (targetDriver?.capacity > 0 && pendingCount > targetDriver.capacity) {
                                alert(`La ruta tiene ${pendingCount} paquetes pendientes y la capacidad de ${targetDriver.name} es ${targetDriver.capacity}.`);
                                return;
                              }

                              setRoutes(old => old.map(x =>
                                x.id === r.id ? { ...x, driverId } : x
                              ));
                            }}
                          >
                            <option value="">Sin repartidor</option>
                            {drivers.filter(d => d.active === false && d.id === r.driverId).map(d => (
                              <option key={d.id} value={d.id} disabled>{d.name} (inactivo)</option>
                            ))}
                            {activeDrivers.map(d => (
                              <option key={d.id} value={d.id}>{d.name}</option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <div className="stats">
                        <Stat title="Pendientes" value={items.filter(p => p.status === "Pendiente").length} icon="◷" color={C.yellow}/>
                        <Stat title="En reparto" value={items.filter(p => p.status === "En reparto").length} icon="🚚" color={C.blue}/>
                        <Stat title="Entregados" value={items.filter(p => p.status === "Entregado").length} icon="✓" color={C.green}/>
                        <Stat title="Ubicados" value={items.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon)).length} icon="📍" color={C.purple}/>
                      </div>

                      <div style={{
                        ...panelStyle,
                        borderTop: `4px solid ${C.blue}`
                      }}>
                        <h2 style={{ color: "#68a9ff" }}>1. Paquetes del repartidor</h2>
                        <p className="muted">Buscá, seleccioná y agregá paquetes a este recorrido.</p>

                        <input
                          style={inputStyle}
                          placeholder="🔎 Buscar código, destinatario o dirección..."
                          value={searchPackage[r.id] || ""}
                          onChange={e => setSearchPackage(old => ({
                            ...old,
                            [r.id]: e.target.value
                          }))}
                        />

                        <label>
                          Filtrar por zona
                          <select
                            style={inputStyle}
                            value={zone}
                            onChange={e => setFilterZone(old => ({
                              ...old,
                              [r.id]: e.target.value
                            }))}
                          >
                            <option value="">Todas las zonas</option>
                            {zones.map(z => <option key={z} value={z}>{z}</option>)}
                          </select>
                        </label>

                        <div style={{
                          maxHeight: "300px",
                          overflowY: "auto",
                          background: "#111e2e",
                          borderRadius: "10px",
                          padding: "8px"
                        }}>
                          {filtered.map(p => (
                            <label
                              key={p.id}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "12px",
                                padding: "12px",
                                borderBottom: "1px solid #304258",
                                cursor: "pointer"
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={selectedIds.includes(p.id)}
                                onChange={() => togglePackageSelection(r.id, p.id)}
                                style={{
                                  width: "18px",
                                  height: "18px",
                                  accentColor: C.green
                                }}
                              />
                              <span>
                                <strong>{p.tracking} · {p.recipient}</strong>
                                <br/>
                                <small style={{ color: "#a8b8ca" }}>
                                  {p.address} · {p.zone || "Sin zona"}
                                </small>
                              </span>
                            </label>
                          ))}
                          {!filtered.length && (
                            <p className="muted">No hay paquetes disponibles con este filtro.</p>
                          )}
                        </div>

                        <div style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: "12px",
                          marginTop: "15px"
                        }}>
                          <span style={badgeStyle(C.blue)}>
                            {selectedIds.length} seleccionados
                          </span>
                          <button
                            disabled={!selectedIds.length}
                            style={{
                              ...buttonStyle(C.green),
                              opacity: selectedIds.length ? 1 : .5
                            }}
                            onClick={() => addPackagesToRoute(r.id)}
                          >
                            + Agregar paquetes
                          </button>
                        </div>

                        <h3 style={{ marginTop: "25px" }}>Envíos asignados</h3>

                        {items.map((p, index) => (
                          <div className="resource" key={p.id}>
                            <div>
                              <strong>{index + 1}. {p.tracking}</strong>
                              <br/>
                              <small>{p.recipient} · {p.address}</small>
                              <br/>
                              <span style={badgeStyle(
                                p.status === "Entregado"
                                  ? C.green
                                  : p.status === "En reparto"
                                    ? C.blue
                                    : C.yellow
                              )}>{p.status}</span>
                            </div>
                            <button
                              className="text-button"
                              style={{ color: "#ff7777" }}
                              onClick={() => removePackageFromRoute(r, p.id)}
                            >
                              Quitar
                            </button>
                          </div>
                        ))}

                        {!items.length && <p className="muted">Todavía no hay paquetes asignados.</p>}
                      </div>

                      <div style={{
                        ...panelStyle,
                        borderTop: `4px solid ${C.orange}`
                      }}>
                        <h2 style={{ color: "#f1ad58" }}>2. Optimización del recorrido</h2>
                        <p className="muted">
                          Calculá el orden de visitas más conveniente. El sistema comienza en el depósito y termina en la última entrega.
                        </p>

                        <div className="resource">
                          <span>Depósito de salida</span>
                          <strong>Ubicación fija</strong>
                        </div>
                        <p className="muted">{DEPOT_ADDRESS}</p>

                        <button
                          disabled={optimizing === r.id || !items.length}
                          style={{
                            ...buttonStyle(C.orange),
                            opacity: items.length ? 1 : .5
                          }}
                          onClick={() => optimizeRoute(r)}
                        >
                          {optimizing === r.id ? "Calculando..." : "🧭 Calcular mejor recorrido"}
                        </button>
                      </div>

                      {proposal && (
                        <div style={{
                          ...panelStyle,
                          border: `2px solid ${C.blue}`,
                          background: "#172c45"
                        }}>
                          <span style={badgeStyle(C.blue)}>PROPUESTA PENDIENTE</span>
                          <h2>3. Revisar propuesta</h2>

                          <div className="resource">
                            <strong>Distancia estimada</strong>
                            <strong>{(proposal.distance / 1000).toFixed(1)} km</strong>
                          </div>
                          <div className="resource">
                            <strong>Tiempo estimado</strong>
                            <strong>{Math.round(proposal.duration / 60)} minutos</strong>
                          </div>

                          <h3>Orden de visitas</h3>
                          {proposal.orderedItems.map((p, index) => (
                            <div className="resource" key={p.id}>
                              <span>
                                <strong style={{ color: "#68a9ff" }}>{index + 1}.</strong>
                                {" "}{p.recipient}
                                <br/>
                                <small>{p.address}</small>
                              </span>
                            </div>
                          ))}

                          <button style={buttonStyle(C.green)} onClick={() => confirmRoute(r.id)}>
                            ✓ Confirmar recorrido
                          </button>

                          <button
                            className="text-button"
                            style={{ color: "#ff8585", marginLeft: "12px" }}
                            onClick={() => discardProposal(r.id)}
                          >
                            Descartar propuesta
                          </button>
                        </div>
                      )}

                      {r.optimized && !proposal && (
                        <div style={{
                          ...panelStyle,
                          borderLeft: `5px solid ${C.green}`
                        }}>
                          <span style={badgeStyle(C.green)}>✓ RECORRIDO CONFIRMADO</span>
                          <h2>4. Recorrido aprobado</h2>

                          <div className="resource">
                            <strong>Distancia</strong>
                            <strong>
                              {Number.isFinite(r.distance)
                                ? (r.distance / 1000).toFixed(1) + " km"
                                : "—"}
                            </strong>
                          </div>

                          <div className="resource">
                            <strong>Tiempo estimado</strong>
                            <strong>
                              {Number.isFinite(r.duration)
                                ? Math.round(r.duration / 60) + " minutos"
                                : "—"}
                            </strong>
                          </div>

                          <button
                            style={buttonStyle(C.blue)}
                            onClick={() => {
                              setSelectedRouteId(r.id);
                              setSection("map");
                            }}
                          >
                            📍 Ver recorrido en el mapa
                          </button>
                        </div>
                      )}

                      <div style={{
                        ...panelStyle,
                        display: "flex",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: "12px"
                      }}>
                        <button className="text-button" onClick={() => setRoutePage("list")}>
                          ← Volver a Mis recorridos
                        </button>
                        <button
                          className="text-button"
                          style={{ color: "#ff7777" }}
                          onClick={() => deleteRoute(r)}
                        >
                          🗑 Eliminar recorrido
                        </button>
                      </div>
                    </>
                  );
                })()}
              </>
            )}

            {routePage === "detail" && !selectedRoute && (
              <div style={panelStyle}>
                <h3>Recorrido no encontrado</h3>
                <button style={buttonStyle(C.blue)} onClick={() => setRoutePage("list")}>
                  Volver a Mis recorridos
                </button>
              </div>
            )}
          </>
        )}

        {section === "map" && (
          <div className="panel">
            <h3>Mapa de entregas - Córdoba</h3>
            <p className="muted">Visualizá los paquetes y recorridos sobre el mapa.</p>

            <div className="stats">
              <Stat title="Total de paquetes" value={packages.length} icon="▣" color={C.blue}/>
              <Stat title="Entregados" value={delivered} icon="✓" color={C.green}/>
              <Stat title="No entregados" value={packages.length - delivered} icon="!" color={C.red}/>
              <Stat title="En reparto" value={inRoute} icon="🚚" color={C.purple}/>
            </div>

            <div style={{
              display: "flex",
              gap: "10px",
              flexWrap: "wrap",
              marginTop: "16px"
            }}>
              <button
                className="primary-button"
                disabled={locating}
                onClick={locatePackages}
              >
                {locating ? "Buscando..." : "📍 Ubicar paquetes"}
              </button>

              <button
                className="primary-button"
                onClick={async () => {
                  try {
                    setMapMessage("Buscando depósito...");
                    await locateDepot();
                    setMapMessage("Depósito ubicado correctamente.");
                  } catch (error) {
                    setMapMessage(error.message);
                  }
                }}
              >
                Ubicar depósito
              </button>

              <button
                type="button"
                className="primary-button map-area-toggle"
                disabled={!mapAreaSelectionActive && mapSelectablePackages.length === 0}
                onClick={() => {
                  if (mapAreaSelectionActive) {
                    setMapAreaSelectionActive(false);
                    setMapMessage(`Selección finalizada: ${mapAreaPackageIds.length} paquete(s). Podés asignarlos o seguir seleccionando.`);
                    return;
                  }
                  setSelectedRouteId("");
                  setMapAreaSelectionActive(true);
                  setMapMessage("Mantené presionado el botón izquierdo y rodeá cada grupo de paquetes que quieras agregar.");
                }}
              >
                {mapAreaSelectionActive
                  ? `Terminar selección · ${mapAreaPackageIds.length} seleccionados`
                  : mapAreaPackageIds.length
                    ? `Iniciar selección por área · ${mapAreaPackageIds.length} seleccionados`
                    : `Seleccionar paquetes por área (${mapSelectablePackages.length})`}
              </button>
            </div>

            {mapAreaSelectionActive && <p className="map-area-hint">Mantené presionado el botón izquierdo y rodeá los grupos que quieras agregar. La selección permanece activa entre grupos y el contador no repite burbujas.</p>}

            {mapAreaPackageIds.length > 0 && <section className="map-area-assignment">
              <div className="map-area-selection-count"><strong>{mapAreaPackageIds.length}</strong><span>paquetes seleccionados</span><small>La cantidad se actualiza al agregar más áreas.</small></div>
              <div className="map-area-assignment-note">{mapCourierShiftsLoading ? "Comprobando el recorrido activo del repartidor…" : activeMapAreaRoute ? `Los paquetes se agregarán a “${activeMapAreaRoute.name}” de ${drivers.find(driver => driver.id === mapAreaDriverId)?.name || "este repartidor"} hasta que finalice la jornada.` : "Este repartidor no tiene un recorrido activo; se creará uno nuevo."}{activeMapAreaRoute && <small>Los paquetes que estaban en otro recorrido se moverán a este.</small>}</div>
              <label>Repartidor<select value={mapAreaDriverId} onChange={event => setMapAreaDriverId(event.target.value)}><option value="">Seleccionar repartidor activo</option>{activeDrivers.map(driver => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label>
              {!activeMapAreaRoute && <label>Nombre del nuevo recorrido<input value={mapAreaRouteName} onChange={event => setMapAreaRouteName(event.target.value)} placeholder={`Recorrido ${new Date().toLocaleDateString("es-AR")}`}/></label>}
              {mapCourierShiftsError && <p className="map-area-load-error">No se pudo consultar el cierre de jornada: {mapCourierShiftsError}. Actualizá la página antes de asignar.</p>}
              <div className="map-area-actions"><button type="button" className="primary-button" disabled={mapCourierShiftsLoading || !!mapCourierShiftsError || !mapAreaDriverId} onClick={createRouteFromMapSelection}>{activeMapAreaRoute ? "Agregar paquetes al recorrido" : "Crear recorrido y asignar"}</button>{mapAreaSelectionBatches.length > 0 && <button type="button" className="map-area-undo" onClick={undoMapAreaSelection}>Deshacer último grupo</button>}<button type="button" className="map-area-clear" onClick={clearMapAreaSelection}>Limpiar selección</button></div>
            </section>}

            <label style={{ display: "block", marginTop: "16px" }}>
              Mostrar recorrido
              <select
                value={selectedRouteId}
                onChange={e => setSelectedRouteId(e.target.value)}
              >
                <option value="">Todos los paquetes</option>
                {routes.map(r => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </label>

            {mapMessage && <p className="muted">{mapMessage}</p>}

            <div style={{
              height: "550px",
              width: "100%",
              marginTop: "20px",
              borderRadius: "12px",
              overflow: "hidden",
              position: "relative",
              zIndex: 1
            }}>
              <MapContainer
                center={[-31.4167, -64.1833]}
                zoom={12}
                scrollWheelZoom
                style={{ height: "100%", width: "100%" }}
              >
                <TileLayer
                  attribution="&copy; OpenStreetMap contributors"
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />

                <MapAreaSelector
                  active={mapAreaSelectionActive}
                  candidates={mapSelectablePackages}
                  onSelect={handleMapAreaSelection}
                  resetKey={mapAreaResetKey}
                  undoKey={mapAreaUndoKey}
                />

                {depot && (
                  <Marker position={[depot.lat, depot.lon]}>
                    <Popup>
                      <strong>DEPÓSITO DE SALIDA</strong>
                      <br/>
                      {DEPOT_ADDRESS}
                    </Popup>
                  </Marker>
                )}

                {selectedRoute?.geometry?.length > 1 && (
                  <Polyline
                    positions={selectedRoute.geometry}
                    pathOptions={{
                      color: "#2378ff",
                      weight: 5,
                      opacity: .85
                    }}
                  />
                )}

                {(selectedRoute
                  ? getRouteItems(selectedRoute)
                  : packages
                )
                  .filter(p =>
                    p.status !== "Entregado" &&
                    Number.isFinite(p.lat) &&
                    Number.isFinite(p.lon)
                  )
                  .map((p, index) => (
                    <Marker
                      key={p.id}
                      position={[p.lat, p.lon]}
                      icon={createNumberedIcon(index + 1, mapAreaPackageIds.includes(p.id) ? "#e68b2f" : getMapPackageColor(p))}
                    >
                      <Popup>
                        <strong>Parada {index + 1}</strong>
                        <br/>
                        {p.recipient}
                        <br/>
                        Código: {p.tracking}
                        <br/>
                        Dirección: {p.address}
                        <br/>
                        Estado: {p.status}
                        <br/>
                        Zona: {p.zone}
                      </Popup>
                    </Marker>
                  ))}
              </MapContainer>
            </div>

            <div className="map-occupancy-legend">
              <span><i style={{ background: C.blue }}/>Sin recorrido</span>
              {drivers.filter(driver => routes.some(route => route.driverId === driver.id)).map(driver => (
                <span key={driver.id}><i style={{ background: getMapPackageColor({ routeId: routes.find(route => route.driverId === driver.id)?.id }) }}/>{driver.name}</span>
              ))}
              {mapAreaPackageIds.length > 0 && <span><i style={{ background: "#e68b2f" }}/>Seleccionados</span>}
            </div>

            <div style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              marginTop: "15px",
              color: "#aabbd0",
              fontSize: "13px"
            }}>
              <div style={{
                width: "25px",
                height: "25px",
                borderRadius: "50%",
                background: C.blue,
                border: "2px solid white",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "white",
                fontWeight: 800
              }}>1</div>
              Cada número representa una parada del recorrido.
            </div>

            <h3 style={{ marginTop: "20px" }}>Paquetes sin ubicación</h3>

            {packages.filter(p =>
              !Number.isFinite(p.lat) ||
              !Number.isFinite(p.lon)
            ).map(p => (
              <div className="resource" key={p.id}>
                <span>{p.tracking} · {p.recipient} · {p.address}</span>
                <span style={{ color: C.yellow }}>Sin ubicar</span>
              </div>
            ))}

            {!packages.some(p =>
              !Number.isFinite(p.lat) ||
              !Number.isFinite(p.lon)
            ) && (
              <p className="muted">Todos los paquetes tienen ubicación.</p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

export default function App() {
  return <AuthGate>{({ signOut }) => <LogisticsApp onSignOut={signOut}/>}</AuthGate>;
}

// ESTADÍSTICAS
function Stat({
  title,
  value,
  icon,
  color = "#3478f6",
  onClick
}) {
  return (
    <div
      className="stat-card"
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      } : undefined}
      style={{
        borderTop: `3px solid ${color}`,
        cursor: onClick ? "pointer" : "default"
      }}
    >
      <div className="stat-icon" style={{ color }}>{icon}</div>
      <div className="stat-title">{title}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

// CAMPOS
function Field({
  label,
  value,
  onChange,
  required = true,
  type = "text",
  min
}) {
  return (
    <label>
      {label}
      <input
        type={type}
        min={min}
        required={required}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={label}
      />
    </label>
  );
}

// BUSCADOR DE DIRECCIONES CON NOMINATIM
function AddressField({ value, onChange, onSelect }) {
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const requestId = useRef(0);

  async function searchAddress(searchValue = value) {
    const query = searchValue.trim();

    if (query.length < 3) {
      setSuggestions([]);
      setShowSuggestions(false);
      setMessage("");
      return;
    }

    const currentRequest = ++requestId.current;
    setLoading(true);
    setMessage("");
    setSuggestions([]);

    try {
      const params = new URLSearchParams({
        format: "jsonv2",
        q: `${query}, Córdoba, Argentina`,
        limit: "6",
        countrycodes: "ar",
        addressdetails: "1",
        "accept-language": "es"
      });

      const response = await fetch(
        `https://nominatim.openstreetmap.org/search?${params}`,
        {
          headers: {
            Accept: "application/json",
            "Accept-Language": "es"
          }
        }
      );

      if (!response.ok) {
        throw new Error(
          "El servicio de direcciones no respondió correctamente. Intentá nuevamente."
        );
      }

      const data = await response.json();

      const results = data
        .map(item => {
          const address = item.address || {};

          const lat = Number(item.lat);
          const lon = Number(item.lon);

          const road =
            address.road ||
            address.pedestrian ||
            address.residential ||
            "";

          const number = address.house_number || "";

          const neighborhood =
            address.neighbourhood ||
            address.suburb ||
            address.quarter ||
            "";

          const city =
            address.city ||
            address.town ||
            address.village ||
            address.municipality ||
            "";

          const province =
            address.state ||
            "Córdoba";

          const shortAddress = [
            road ? `${road} ${number}`.trim() : "",
            neighborhood,
            city,
            province
          ].filter(Boolean).join(", ");

          return {
            address: shortAddress || item.display_name,
            lat,
            lon,
            displayName: item.display_name
          };
        })
        .filter(item =>
          item.address &&
          Number.isFinite(item.lat) &&
          Number.isFinite(item.lon)
        );

      if (currentRequest !== requestId.current) return;
      setSuggestions(results);
      setShowSuggestions(true);

      if (!results.length) {
        setMessage(
          "No encontramos esa dirección. Probá agregando el barrio o una calle cercana."
        );
      } else {
        setMessage(
          `Encontramos ${results.length} resultado(s). Seleccioná la dirección correcta.`
        );
      }
    } catch (error) {
      if (currentRequest !== requestId.current) return;
      setMessage(
        error.message || "No se pudo buscar la dirección."
      );
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }

  useEffect(() => {
    requestId.current += 1;
    const query = value.trim();
    if (query.length < 3) {
      requestId.current += 1;
      setSuggestions([]);
      setShowSuggestions(false);
      setLoading(false);
      setMessage("");
      return;
    }

    const timer = setTimeout(() => searchAddress(query), 500);
    return () => clearTimeout(timer);
  }, [value]);

  function selectSuggestion(item) {
    onSelect({
      address: item.address,
      lat: item.lat,
      lon: item.lon
    });

    setSuggestions([]);
    setShowSuggestions(false);
    setMessage("✓ Dirección seleccionada y ubicada en el mapa.");
  }

  return (
    <label
      className="address-field"
      style={{
        position: "relative",
        display: "block",
        width: "100%"
      }}
    >
      Dirección

      <input
        required
        autoComplete="off"
        value={value}
        placeholder="Ej. San Martín 450"
        onChange={e => {
          onChange(e.target.value);
        }}
        onKeyDown={e => {
          if (e.key === "Enter") {
            e.preventDefault();
            searchAddress();
          }
        }}
        style={{
          width: "100%",
          padding: "12px",
          borderRadius: "8px",
          border: "1px solid #354963",
          background: "#101b2a",
          color: "#fff",
          marginTop: "7px",
          marginBottom: "8px",
          boxSizing: "border-box"
        }}
      />

      {message && (
        <div style={{
          color: message.startsWith("✓")
            ? "#55d69b"
            : "#aabbd0",
          fontSize: "12px",
          marginBottom: "10px",
          lineHeight: "1.5"
        }}>
          {message}
        </div>
      )}

      {showSuggestions && suggestions.length > 0 && (
        <div style={{
          position: "relative",
          zIndex: 9999,
          background: "#17283d",
          border: "1px solid #426080",
          borderRadius: "9px",
          boxShadow: "0 8px 25px rgba(0,0,0,.45)",
          overflow: "hidden",
          marginBottom: "12px"
        }}>
          {suggestions.map((item, index) => (
            <button
              key={`${item.lat}-${item.lon}-${index}`}
              type="button"
              onClick={() => selectSuggestion(item)}
              style={{
                display: "block",
                width: "100%",
                textAlign: "left",
                padding: "13px",
                background: "transparent",
                color: "#fff",
                border: "none",
                borderBottom: "1px solid #304258",
                cursor: "pointer",
                fontSize: "13px",
                lineHeight: "1.5"
              }}
              onMouseEnter={e => {
                e.currentTarget.style.background = "#263e59";
              }}
              onMouseLeave={e => {
                e.currentTarget.style.background = "transparent";
              }}
            >
              <span style={{
                color: "#68a9ff",
                marginRight: "8px"
              }}>
                📍
              </span>
              {item.address}
            </button>
          ))}
        </div>
      )}
    </label>
  );
}

// TABLAS VACÍAS
function Empty({ cols }) {
  return (
    <tr>
      <td colSpan={cols} className="empty">
        No hay registros todavía.
      </td>
    </tr>
  );
}
