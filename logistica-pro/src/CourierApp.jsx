import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, Marker, Polyline, TileLayer } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { supabase } from "./lib/supabaseClient";
import PackageScanner from "./PackageScanner";
import "./CourierApp.css";

const NAV = [
  ["home", "Jornada", "⌂"], ["packages", "Paquetes", "▤"],
  ["map", "Mapa", "⌖"], ["scanner", "Escáner", "▦"],
  ["deliveries", "Entregas", "✓"], ["proofs", "Comprobantes", "▧"],
  ["history", "Historial", "◷"], ["profile", "Mi perfil", "◉"]
];
const DELIVERY_STATUSES = ["Pendiente", "En reparto", "Entregado", "Domicilio cerrado", "Destinatario ausente", "Rechazado", "Dirección incorrecta", "Reprogramado"];
const DELIVERY_FAILURE_STATUSES = ["Ausente", "Domicilio cerrado", "Destinatario ausente", "Rechazado", "Dirección incorrecta", "Reprogramado"];
const deliveryStatusTone = status => status === "Entregado" ? "delivered" : DELIVERY_FAILURE_STATUSES.includes(status) ? "issue" : "pending";
const STATUS_CLASS = {
  "Pendiente": "pending", "En reparto": "active", "Entregado": "delivered",
  "Ausente": "issue", "Destinatario ausente": "issue", "Domicilio cerrado": "issue",
  "Rechazado": "issue", "Dirección incorrecta": "issue", "Reprogramado": "rescheduled"
};

function createDemoWorkspace() {
  const now = new Date().toISOString();
  const shiftStart = new Date(); shiftStart.setHours(8, 0, 0, 0);
  const previousStart = new Date(); previousStart.setDate(previousStart.getDate() - 1); previousStart.setHours(8, 5, 0, 0);
  const previousEnd = new Date(previousStart.getTime() + 8 * 60 * 60 * 1000);
  const packages = [
    ["demo-001", "LP-10482", "María González", "Av. Colón 1240, Córdoba", "En reparto", -31.4108, -64.1902],
    ["demo-002", "LP-10483", "Juan Pérez", "Dean Funes 530, Córdoba", "Pendiente", -31.4141, -64.1848],
    ["demo-003", "LP-10484", "Lucía Fernández", "Obispo Trejo 680, Córdoba", "Entregado", -31.4214, -64.1897],
    ["demo-004", "LP-10485", "Carlos Romero", "Santa Rosa 920, Córdoba", "Domicilio cerrado", -31.4072, -64.1882],
    ["demo-005", "LP-10486", "Sofía Martínez", "Bv. San Juan 410, Córdoba", "En reparto", -31.4201, -64.1926],
    ["demo-006", "LP-10487", "Diego Sosa", "Catamarca 370, Córdoba", "Pendiente", -31.4094, -64.1785]
  ].map(([id, tracking, recipient, address, status, lat, lon], index) => ({
    id, tracking, recipient, address, status, lat, lon, phone: `+54 351 555 01${String(index).padStart(2, "0")}`,
    zone: "Centro", route_id: index < 4 ? "demo-route-1" : "demo-route-2", created_at: now
  }));
  return {
    driver: { id: "demo-courier", name: "Alex Repartidor", phone: "+54 351 555 0100", vehicle: "Moto", plate: "AB 123 CD", capacity: 30, schedule: "Lun a sáb · 08:00 a 17:00" },
    routes: [
      { id: "demo-route-1", name: "Centro · Mañana", driver_id: "demo-courier", package_ids: packages.slice(0, 4).map(pkg => pkg.id), optimized: true, created_at: now },
      { id: "demo-route-2", name: "Centro · Tarde", driver_id: "demo-courier", package_ids: packages.slice(4).map(pkg => pkg.id), optimized: false, created_at: now }
    ],
    packages,
    events: [{ id: 1, package_id: "demo-003", driver_id: "demo-courier", status: "Entregado", note: "Entregado a la destinataria", occurred_at: now, latitude: -31.4214, longitude: -64.1897 }],
    shifts: [
      { id: "demo-shift-today", driver_id: "demo-courier", started_at: shiftStart.toISOString(), ended_at: null },
      { id: "demo-shift-previous", driver_id: "demo-courier", started_at: previousStart.toISOString(), ended_at: previousEnd.toISOString() }
    ]
  };
}

export default function CourierApp({ profile, onSignOut, demoMode = false }) {
  const [section, setSection] = useState("home");
  const [driver, setDriver] = useState(null);
  const [routes, setRoutes] = useState([]);
  const [packages, setPackages] = useState([]);
  const [events, setEvents] = useState([]);
  const [monthlyDeliveredEvents, setMonthlyDeliveredEvents] = useState([]);
  const [shiftSessions, setShiftSessions] = useState([]);
  const [historyAvailable, setHistoryAvailable] = useState(false);
  const [shiftsAvailable, setShiftsAvailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [busyPackageId, setBusyPackageId] = useState("");
  const [deliveryPackage, setDeliveryPackage] = useState(null);
  const [resultStatus, setResultStatus] = useState("Entregado");
  const [receiverType, setReceiverType] = useState("Titular");
  const [receiverName, setReceiverName] = useState("");
  const [receiverDocument, setReceiverDocument] = useState("");
  const [receiverPhoto, setReceiverPhoto] = useState(null);
  const [deliveryNote, setDeliveryNote] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [shiftFilter, setShiftFilter] = useState("Todos");
  const [shiftSummary, setShiftSummary] = useState(null);
  const [selectedMapStopId, setSelectedMapStopId] = useState(null);

  const loadWork = useCallback(async ({ quiet = false } = {}) => {
    if (demoMode) {
      const demo = createDemoWorkspace();
      setDriver(demo.driver); setRoutes(demo.routes); setPackages(demo.packages); setEvents(demo.events); setShiftSessions(demo.shifts);
      const now = new Date(); const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime(); const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
      setMonthlyDeliveredEvents(demo.events.filter(event => event.status === "Entregado" && new Date(event.occurred_at).getTime() >= monthStart && new Date(event.occurred_at).getTime() < nextMonth));
      setLoading(false); setError("");
      return;
    }
    if (!profile.driver_id) {
      setError("Esta cuenta todavía no está vinculada a un repartidor.");
      setLoading(false);
      return;
    }
    if (!quiet) setLoading(true);
    setError("");
    const [driverResult, routesResult, packagesResult] = await Promise.all([
      supabase.from("drivers").select("*").eq("id", profile.driver_id).maybeSingle(),
      supabase.from("routes").select("*").eq("driver_id", profile.driver_id).order("created_at", { ascending: true }),
      supabase.from("packages").select("*").not("route_id", "is", null).order("created_at", { ascending: true })
    ]);
    const failure = driverResult.error || routesResult.error || packagesResult.error;
    if (failure) setError(`No se pudieron cargar tus datos: ${failure.message}`);
    else {
      setDriver(driverResult.data);
      setRoutes(routesResult.data || []);
      setPackages(packagesResult.data || []);
    }
    // El historial es opcional hasta aplicar la migración operativa nueva.
    const eventsResult = await supabase.from("delivery_events").select("id,package_id,driver_id,status,note,occurred_at,latitude,longitude,receiver_name,proof_photo_path").eq("driver_id", profile.driver_id).order("occurred_at", { ascending: false }).limit(1000);
    setHistoryAvailable(!eventsResult.error);
    setEvents(eventsResult.data || []);
    const monthNow = new Date(); const monthStart = new Date(monthNow.getFullYear(), monthNow.getMonth(), 1); const nextMonth = new Date(monthNow.getFullYear(), monthNow.getMonth() + 1, 1);
    const monthlyResult = await supabase.from("delivery_events").select("package_id,status,occurred_at,receiver_name,receiver_document").eq("driver_id", profile.driver_id).eq("status", "Entregado").gte("occurred_at", monthStart.toISOString()).lt("occurred_at", nextMonth.toISOString()).order("occurred_at", { ascending: false }).limit(1000);
    setMonthlyDeliveredEvents(monthlyResult.data || (eventsResult.data || []).filter(event => event.status === "Entregado" && new Date(event.occurred_at) >= monthStart && new Date(event.occurred_at) < nextMonth));
    const shiftsResult = await supabase.from("courier_shifts").select("id,driver_id,started_at,ended_at,start_latitude,start_longitude,end_latitude,end_longitude,note").eq("driver_id", profile.driver_id).order("started_at", { ascending: false }).limit(100);
    setShiftsAvailable(!shiftsResult.error);
    setShiftSessions(shiftsResult.data || []);
    setLoading(false);
  }, [profile.driver_id, demoMode]);

  useEffect(() => { loadWork(); }, [loadWork]);
  useEffect(() => {
    if (demoMode) return undefined;
    const channel = supabase.channel(`courier-${profile.driver_id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "packages" }, () => loadWork({ quiet: true }))
      .on("postgres_changes", { event: "*", schema: "public", table: "routes" }, () => loadWork({ quiet: true }));
    if (historyAvailable) channel.on("postgres_changes", { event: "*", schema: "public", table: "delivery_events" }, () => loadWork({ quiet: true }));
    if (shiftsAvailable) channel.on("postgres_changes", { event: "*", schema: "public", table: "courier_shifts" }, () => loadWork({ quiet: true }));
    channel
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [profile.driver_id, loadWork, demoMode, historyAvailable, shiftsAvailable]);

  const routeItems = useMemo(() => routes.map(route => {
    const items = packages.filter(pkg => pkg.route_id === route.id);
    const order = new Map((route.package_ids || []).map((id, index) => [id, index]));
    items.sort((a, b) => (order.get(a.id) ?? 99999) - (order.get(b.id) ?? 99999));
    return { ...route, items };
  }), [routes, packages]);
  const routeStops = routeItems.flatMap(route => route.items.map(pkg => ({ ...pkg, route_name: route.name })));
  const total = packages.length;
  const deliveredCount = packages.filter(pkg => pkg.status === "Entregado").length;
  const activeCount = packages.filter(pkg => pkg.status === "En reparto").length;
  const failedCount = packages.filter(pkg => DELIVERY_FAILURE_STATUSES.includes(pkg.status)).length;
  const monthlyDeliveredCount = new Set(monthlyDeliveredEvents.map(event => event.package_id)).size;
  const pendingCount = packages.filter(pkg => pkg.status === "Pendiente").length;
  const nextStop = routeStops.find(pkg => pkg.status !== "Entregado" && pkg.status !== "Rechazado");
  const currentShift = shiftSessions.find(shift => !shift.ended_at);
  const todayDate = new Date().toDateString();
  const shiftCompletedToday = shiftSessions.some(shift => shift.ended_at && new Date(shift.ended_at).toDateString() === todayDate);
  const activeSection = shiftCompletedToday ? "profile" : section;
  const visibleNav = shiftCompletedToday ? NAV.filter(([id]) => id === "profile") : NAV;
  const filteredPackages = packages.filter(pkg => {
    const matchesQuery = `${pkg.tracking} ${pkg.recipient} ${pkg.address}`.toLowerCase().includes(query.trim().toLowerCase());
    const matchesStatus = shiftFilter === "Todos" || (shiftFilter === "No entregados" ? pkg.status !== "Entregado" : pkg.status === shiftFilter);
    return matchesQuery && matchesStatus;
  });

  async function savePackageStatus(pkg, status) {
    setBusyPackageId(pkg.id); setError(""); setNotice("");
    try {
      if (demoMode) {
        const occurredAt = new Date().toISOString();
        setPackages(old => old.map(item => item.id === pkg.id ? { ...item, status, delivery_attempted_at: status === "Pendiente" || status === "En reparto" ? item.delivery_attempted_at : occurredAt, loaded_at: status === "En reparto" ? item.loaded_at || occurredAt : status === "Pendiente" ? null : item.loaded_at } : item));
        setEvents(old => [{ id: `demo-${Date.now()}`, package_id: pkg.id, driver_id: profile.driver_id, status, note: "Estado actualizado desde el registro de entregas.", occurred_at: occurredAt }, ...old]);
      } else {
        const { error: statusError } = await supabase.rpc("update_courier_package_status", { p_package_id: pkg.id, p_status: status });
        if (statusError) throw statusError;
        await loadWork({ quiet: true });
      }

      setNotice(`Estado actualizado a «${status}» para ${pkg.tracking}.`);
      return true;
    } catch (statusError) {
      setError(`No se pudo actualizar el estado: ${statusError.message}`);
      return false;
    } finally { setBusyPackageId(""); }
  }
  function openResult(pkg, status = "Entregado") {
    setDeliveryPackage(pkg); setResultStatus(status); setReceiverType(pkg.receiver_type || "Titular");
    setReceiverName(pkg.receiver_name || pkg.recipient || ""); setReceiverDocument(pkg.receiver_document || "");
    setReceiverPhoto(null); setDeliveryNote(pkg.delivery_note || ""); setError("");
  }
  async function recordResult(pkg, status, info = {}) {
    setBusyPackageId(pkg.id); setError("");
    if (demoMode) {
      const occurredAt = new Date().toISOString();
      setPackages(old => old.map(item => item.id === pkg.id ? { ...item, status, delivery_attempted_at: occurredAt, delivery_note: info.note || "", receiver_name: info.receiverName || item.recipient } : item));
      setEvents(old => [{ id: `demo-${Date.now()}`, package_id: pkg.id, driver_id: profile.driver_id, status, note: info.note || "Resultado registrado en modo demostración", occurred_at: occurredAt, latitude: pkg.lat, longitude: pkg.lon, receiver_name: info.receiverName || pkg.recipient }, ...old]);
      setDeliveryPackage(null); setNotice(`Simulación: se registró “${status}” para ${pkg.tracking}.`); setBusyPackageId("");
      return;
    }
    let position = null;
    if (navigator.geolocation) position = await new Promise(resolve => navigator.geolocation.getCurrentPosition(
      location => resolve(location.coords), () => resolve(null), { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 }
    ));
    if (status === "Entregado" && historyAvailable && !position) {
      setError("Para confirmar la entrega, habilitá la ubicación GPS del dispositivo e intentá de nuevo.");
      setBusyPackageId("");
      return;
    }
    let photoPath = pkg.proof_photo_path || null;
    try {
      if (info.photo) {
        const ext = info.photo.name.split(".").pop()?.toLowerCase() || "jpg";
        photoPath = `${pkg.id}/${crypto.randomUUID()}.${ext}`;
        const { error: uploadError } = await supabase.storage.from("delivery-proofs").upload(photoPath, info.photo, { contentType: info.photo.type || "image/jpeg" });
        if (uploadError) throw uploadError;
      }
      const legacyStatus = status === "Domicilio cerrado" || status === "Destinatario ausente" || status === "Dirección incorrecta"
        ? "Ausente" : status === "Reprogramado" ? "Rechazado" : status;
      const resultArgs = {
        p_package_id: pkg.id, p_status: historyAvailable ? status : legacyStatus, p_note: info.note || (status !== legacyStatus ? `Resultado detallado: ${status}` : ""),
        p_lat: position?.latitude ?? null, p_lon: position?.longitude ?? null,
        p_receiver_type: info.receiverType ?? null, p_receiver_name: info.receiverName ?? null,
        p_receiver_document: info.receiverDocument ?? null, p_proof_photo_path: photoPath,
        p_signature_path: null
      };
      if (!historyAvailable) delete resultArgs.p_signature_path;
      const { error: saveError } = await supabase.rpc("record_delivery_result", resultArgs);
      if (saveError) throw saveError;
      setDeliveryPackage(null); setNotice(`Se registró “${status}” para ${pkg.tracking}.`);
      await loadWork({ quiet: true });
    } catch (saveError) {
      setError(`No se pudo registrar el resultado: ${saveError.message}`);
    } finally { setBusyPackageId(""); }
  }
  function saveDeliveryReceipt() {
    if (!shiftSummary) return;
    const escapeHtml = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;");
    const printWindow = window.open("", "_blank");
    if (!printWindow) { window.alert("Permití las ventanas emergentes para guardar el comprobante."); return; }
    const receiptHtml = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Comprobante de jornada</title><style>body{margin:0;padding:36px;background:#eef3f9;font-family:Arial,sans-serif;color:#18324f}.receipt{max-width:620px;margin:auto;padding:32px;border:1px solid #d7e3f0;border-radius:18px;background:white;box-shadow:0 12px 36px #16324f18}.brand{color:#2b70cb;font-size:12px;font-weight:800;letter-spacing:.12em}.tag{display:inline-block;margin-top:22px;padding:7px 10px;border-radius:20px;background:#e7f7ee;color:#17784e;font-size:11px;font-weight:800}h1{margin:12px 0 24px;font-size:25px}.count{display:flex;align-items:center;justify-content:space-between;padding:18px;border-radius:13px;background:#eaf2ff;color:#225eae}.count strong{font-size:38px}.details{display:grid;gap:13px;margin-top:22px}.details small{display:block;margin-bottom:4px;color:#718399;font-size:10px}.details strong{font-size:14px}.foot{margin-top:28px;padding-top:14px;border-top:1px solid #e5ebf2;color:#7c8ca0;font-size:10px}@media print{body{padding:0;background:white}.receipt{border:0;box-shadow:none}}</style></head><body><main class="receipt"><div class="brand">LOGÍSTICA PRO</div><div class="tag">JORNADA FINALIZADA</div><h1>Comprobante de entregas</h1><div class="count"><span>Encomiendas entregadas</span><strong>${shiftSummary.delivered}</strong></div><div class="details"><div><small>Fecha y hora de finalización</small><strong>${escapeHtml(new Date(shiftSummary.endedAt).toLocaleString("es-AR", { dateStyle: "full", timeStyle: "short" }))}</strong></div><div><small>Recorrido</small><strong>${escapeHtml(shiftSummary.routeName)}</strong></div><div><small>Chofer</small><strong>${escapeHtml(shiftSummary.driver.name)}</strong></div><div><small>Vehículo</small><strong>${escapeHtml([shiftSummary.driver.vehicle, shiftSummary.driver.plate].filter(Boolean).join(" · ") || "Sin configurar")}</strong></div></div><div class="foot">Comprobante generado desde Logística Pro.</div></main></body></html>`;
    printWindow.document.open(); printWindow.document.write(receiptHtml); printWindow.document.close();
    printWindow.onload = () => { printWindow.focus(); printWindow.print(); };
  }
  async function toggleShift() {
    setError(""); setNotice("");
    if (!currentShift && shiftCompletedToday) return;
    const endingAt = new Date();
    const summary = currentShift ? {
      total: packages.length, pending: pendingCount, active: activeCount, delivered: deliveredCount, notDelivered: failedCount,
      endedAt: endingAt.toISOString(), routeName: routeItems.map(route => route.name).filter(Boolean).join(" · ") || "Sin recorrido asignado",
      driver: { name: driver?.name || "Repartidor", phone: driver?.phone || "", vehicle: driver?.vehicle || "", plate: driver?.plate || "" }
    } : null;
    if (demoMode) {
      if (currentShift) {
        setShiftSessions(old => old.map(shift => shift.id === currentShift.id ? { ...shift, ended_at: endingAt.toISOString() } : shift));
        setShiftSummary(summary);
      } else {
        setShiftSessions(old => [{ id: `demo-shift-${Date.now()}`, driver_id: profile.driver_id, started_at: endingAt.toISOString(), ended_at: null }, ...old]);
      }
      return;
    }
    if (!shiftsAvailable) {
      setError("La gestión de jornadas necesita aplicar las migraciones de jornadas en Supabase.");
      return;
    }
    let position = null;
    if (navigator.geolocation) position = await new Promise(resolve => navigator.geolocation.getCurrentPosition(
      location => resolve(location.coords), () => resolve(null), { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 }
    ));
    const rpc = currentShift ? "end_courier_shift" : "start_courier_shift";
    const { error: shiftError } = await supabase.rpc(rpc, {
      p_lat: position?.latitude ?? null,
      p_lon: position?.longitude ?? null
    });
    if (shiftError) setError(`No se pudo ${currentShift ? "finalizar" : "iniciar"} la jornada: ${shiftError.message}`);
    else {
      if (currentShift) {
        setShiftSessions(old => old.map(shift => shift.id === currentShift.id ? { ...shift, ended_at: endingAt.toISOString() } : shift));
        setShiftSummary(summary);
      }
      await loadWork({ quiet: true });
    }
  }
  function checkGpsPermission() {
    if (!navigator.geolocation) { setNotice("Este dispositivo no ofrece ubicación GPS al navegador."); return; }
    navigator.geolocation.getCurrentPosition(
      () => setNotice("Ubicación GPS disponible."),
      () => setError("No se pudo acceder al GPS. Revisá los permisos de ubicación del navegador."),
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 }
    );
  }
  async function sendPasswordReset() {
    if (!profile.email) { setError("No encontramos el correo de esta cuenta."); return; }
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(profile.email, { redirectTo: window.location.origin });
    if (resetError) setError(`No se pudo enviar el enlace: ${resetError.message}`);
    else setNotice("Te enviamos un enlace para cambiar la contraseña.");
  }
  async function registerLoad() {
    if (!currentShift && !demoMode) {
      setError("Iniciá la jornada antes de registrar la carga.");
      return;
    }
    if (!historyAvailable && !demoMode) {
      setError("La base todavía no tiene habilitado el registro de carga. Aplicá la migración courier_operations en Supabase.");
      return;
    }
    const ids = packages.filter(pkg => pkg.status === "Pendiente").map(pkg => pkg.id);
    if (!ids.length) { setNotice("No hay paquetes pendientes para cargar."); return; }
    if (demoMode) {
      const now = new Date().toISOString();
      setPackages(old => old.map(pkg => ids.includes(pkg.id) ? { ...pkg, status: "En reparto", loaded_at: now } : pkg));
      setEvents(old => [...ids.map(id => ({ id: `demo-${id}-${Date.now()}`, package_id: id, driver_id: profile.driver_id, status: "En reparto", note: "Carga registrada en modo demostración", occurred_at: now })), ...old]);
      setNotice(`Simulación: carga registrada para ${ids.length} paquete(s).`);
      return;
    }
    setError("");
    const { data, error: loadError } = await supabase.rpc("record_courier_load", { p_package_ids: ids });
    if (loadError) setError(`No se pudo registrar la carga: ${loadError.message}`);
    else { setNotice(`Carga registrada: ${data} paquete(s) pasaron a En reparto.`); await loadWork({ quiet: true }); }
  }
  function handleScanned(result) {
    setScannerOpen(false);
    const found = packages.find(pkg => pkg.tracking.toLowerCase() === result.tracking.toLowerCase());
    if (found) { setSection("packages"); setQuery(found.tracking); setNotice(found.status === "En reparto" ? `El paquete ${found.tracking} ya está registrado en la carga.` : `Paquete ${found.tracking} encontrado en tus recorridos.`); }
    else setNotice(`El código ${result.tracking} no pertenece a los paquetes de tus recorridos.`);
  }
  function openScanner() { setSection("scanner"); setScannerOpen(true); }
  async function optimizeRoute(route) {
    if (demoMode) { setNotice("La navegación externa está desactivada en la simulación."); return; }
    const stops = route.items.filter(pkg => Number.isFinite(pkg.lat) && Number.isFinite(pkg.lon) && pkg.status !== "Entregado");
    if (!stops.length) { setNotice("Este recorrido no tiene direcciones ubicadas para optimizar."); return; }
    const mapWindow = window.open("about:blank", "_blank");
    const currentPosition = navigator.geolocation ? await new Promise(resolve => navigator.geolocation.getCurrentPosition(
      location => resolve({ lat: location.coords.latitude, lon: location.coords.longitude }),
      () => resolve(null), { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 }
    )) : null;
    const ordered = [];
    const remaining = [...stops];
    let point = currentPosition || remaining.shift();
    const origin = point;
    while (remaining.length) {
      remaining.sort((a, b) => Math.hypot(a.lat - point.lat, a.lon - point.lon) - Math.hypot(b.lat - point.lat, b.lon - point.lon));
      const closest = remaining.shift(); ordered.push(closest); point = closest;
    }
    if (!currentPosition && stops.length === 1) ordered.push(stops[0]);
    const destination = ordered.at(-1) || origin;
    const waypoints = ordered.slice(0, -1).map(stop => `${stop.lat},${stop.lon}`).join("|");
    const url = `https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lon}&destination=${destination.lat},${destination.lon}${waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ""}&travelmode=driving`;
    if (mapWindow) mapWindow.location.href = url;
  }
  function navigateTo(pkg) {
    if (demoMode) { setNotice(`Simulación: navegación a ${pkg.address}.`); return; }
    const mapWindow = window.open("about:blank", "_blank");
    const target = Number.isFinite(pkg.lat) && Number.isFinite(pkg.lon) ? `${pkg.lat},${pkg.lon}` : pkg.address;
    const openDirections = position => {
      const origin = position ? `&origin=${position.latitude},${position.longitude}` : "";
      if (mapWindow) mapWindow.location.href = `https://www.google.com/maps/dir/?api=1${origin}&destination=${encodeURIComponent(target)}&travelmode=driving`;
    };
    if (navigator.geolocation) navigator.geolocation.getCurrentPosition(location => openDirections(location.coords), () => openDirections(null), { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 });
    else openDirections(null);
  }

  if (shiftSummary) return <main className="courier-shift-summary-screen"><section className="courier-shift-summary"><span className="courier-kicker">JORNADA FINALIZADA</span><h1>Resumen de jornada</h1>
    <div className="courier-summary-metrics"><div><small>Total de paquetes</small><strong>{shiftSummary.total}</strong></div><div><small>Pendientes</small><strong>{shiftSummary.pending}</strong></div><div><small>En reparto</small><strong>{shiftSummary.active}</strong></div><div><small>Entregados</small><strong>{shiftSummary.delivered}</strong></div><div><small>No entregados</small><strong>{shiftSummary.notDelivered}</strong></div></div>
    <div className="courier-monthly-export-row"><button type="button" className="courier-monthly-export" onClick={saveDeliveryReceipt}>Guardar comprobante</button>{monthlyExportMessage && <p role="status">{monthlyExportMessage}</p>}</div>
    <div className="courier-summary-details"><div><small>Finalización del recorrido</small><strong>{new Date(shiftSummary.endedAt).toLocaleString("es-AR", { dateStyle: "full", timeStyle: "short" })}</strong></div><div><small>Recorrido</small><strong>{shiftSummary.routeName}</strong></div><div><small>Chofer</small><strong>{shiftSummary.driver.name}</strong><span>{[shiftSummary.driver.phone, shiftSummary.driver.vehicle, shiftSummary.driver.plate].filter(Boolean).join(" · ") || "Sin más datos configurados"}</span></div></div>
    <button type="button" className="courier-finish-shift" onClick={() => { setShiftSummary(null); setSection("profile"); }}>Ir a Mi perfil</button>
  </section></main>;
  if (loading) return <main className="courier-loading"><div className="courier-spinner"/><p>Cargando tu jornada…</p></main>;
  if (error && !driver && !packages.length) return <main className="courier-loading"><p className="courier-error">{error}</p><button onClick={loadWork}>Reintentar</button></main>;

  return <div className="courier-app">
    <aside className="courier-sidebar">
      <div className="courier-brand"><span>LP</span><div><strong>LOGÍSTICA PRO</strong><small>Panel de reparto</small></div></div>
      <nav>{visibleNav.map(([id, title, icon]) => <button key={id} className={section === id ? "is-current" : ""} onClick={() => id === "scanner" ? openScanner() : setSection(id)}><span>{icon}</span>{title}</button>)}</nav>
      <button className="courier-logout" onClick={onSignOut}>Cerrar sesión</button>
    </aside>
    <main className="courier-main">
      <header className="courier-topbar"><div><span>REPARTO</span><h1>{NAV.find(([id]) => id === activeSection)?.[1] || "Jornada"}</h1></div>{!shiftCompletedToday && <button className="courier-refresh" onClick={() => loadWork()}>↻ <span>Actualizar</span></button>}</header>
      {demoMode && !shiftCompletedToday && <div className="courier-demo-banner"><strong>Modo demostración</strong><span>Los cambios son de prueba y no se guardan en Supabase.</span><button onClick={onSignOut}>Salir de la demo</button></div>}
      <section className="courier-driver-strip"><div className="courier-avatar">{driver?.name?.trim().charAt(0).toUpperCase() || "R"}</div><div><small>Buen día,</small><strong>{driver?.name || "Repartidor"}</strong><span>{[driver?.vehicle, driver?.plate].filter(Boolean).join(" · ") || "Vehículo sin configurar"}</span></div></section>
{(!shiftCompletedToday || currentShift) && <section className={`courier-shift-control ${currentShift ? "is-open" : ""}`}><div><span className="courier-shift-dot"/><div><strong>{currentShift ? "Jornada en curso" : shiftCompletedToday ? "Jornada finalizada" : "Sin jornada en curso"}</strong><small>{currentShift ? `Inicio: ${new Date(currentShift.started_at).toLocaleDateString("es-AR")} · ${new Date(currentShift.started_at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}` : shiftCompletedToday ? "El recorrido de hoy ya fue finalizado." : "Todavía no hay una jornada iniciada hoy."}</small></div></div><div className="courier-shift-package-count"><small>Total de encomiendas</small><strong>{total}</strong></div></section>}
      {(error || notice) && <div className={error ? "courier-alert is-error" : "courier-alert"} role={error ? "alert" : "status"}>{error || notice}<button onClick={() => { setError(""); setNotice(""); }}>×</button></div>}

      {activeSection === "home" && <>
        <section className="courier-today-routes"><div className="courier-section-heading"><div><h2>Recorrido de hoy</h2></div></div>{routeItems.length ? routeItems.map(route => <article key={route.id}>{route.name}</article>) : <p>Sin recorrido asignado para hoy.</p>}</section>
{(currentShift || !shiftCompletedToday) && <div className="courier-home-footer"><button className="courier-finish-shift" onClick={toggleShift} disabled={!shiftsAvailable && !demoMode}>{currentShift ? "Finalizar jornada" : "Iniciar jornada"}</button></div>}
      </>}

      {activeSection === "packages" && <><div className="courier-section-heading"><div><h2>Gestión de paquetes</h2><p>Buscá por código, destinatario o dirección.</p></div><button onClick={openScanner}>▦ Escanear</button></div><div className="courier-toolbar"><input aria-label="Buscar paquete" placeholder="Código de seguimiento…" value={query} onChange={e => setQuery(e.target.value)}/><select value={shiftFilter} onChange={e => setShiftFilter(e.target.value)}><option>Todos</option><option>Pendiente</option><option>En reparto</option><option>Entregado</option><option>No entregados</option></select></div><div className="courier-package-list">{filteredPackages.map(pkg => <PackageRow key={pkg.id} pkg={pkg} onResult={openResult}/>)}</div>{!filteredPackages.length && <EmptyState title="No encontramos paquetes" text="Probá con otro código o cambiá el filtro."/>}</>}

      {activeSection === "map" && <><div className="courier-section-heading"><div><h2>Mapa y recorrido</h2><p>Paradas numeradas según el orden asignado por administración.</p></div>{routeItems[0] && <button onClick={() => optimizeRoute(routeItems[0])}>Optimizar en Google Maps</button>}</div><CourierMap stops={routeStops} selectedStopId={selectedMapStopId} onSelectStop={pkg => setSelectedMapStopId(pkg.id)} onOpenResult={openResult}/><div className="courier-stop-list">{routeStops.map((pkg, index) => <PackageRow key={pkg.id} pkg={pkg} number={index + 1} onResult={openResult}/>)}</div><p className="courier-map-note">La navegación se abre en Google Maps. Compartimos con Google Maps la ubicación actual y las direcciones del recorrido para armar el trayecto.</p></>}

      {activeSection === "scanner" && <><div className="courier-section-heading"><div><h2>Escáner</h2><p>Buscá un paquete o registrá la carga del recorrido.</p></div></div><div className="courier-tool-grid"><button onClick={openScanner}><b>▦</b><strong>Escanear código</strong><span>Cámara o lector USB</span></button><button onClick={() => { setSection("packages"); setQuery(""); }}><b>⌕</b><strong>Buscar paquete</strong><span>Por número de seguimiento</span></button><button onClick={registerLoad} disabled={!pendingCount || (!currentShift && !demoMode) || (!historyAvailable && !demoMode)}><b>↓</b><strong>Registrar carga</strong><span>{pendingCount} paquete(s) pendientes</span></button><button onClick={() => setSection("packages")}><b>✓</b><strong>Registrar entrega</strong><span>Desde el paquete asignado</span></button></div><div className="courier-info-card"><strong>Control de duplicados</strong><p>Al escanear, el código se contrasta con los paquetes de tus recorridos. Si ya existe, se abre ese envío; si no está asignado a tu cuenta, se informa y no se registra como otro paquete.</p></div></>}

      {activeSection === "deliveries" && <><div className="courier-section-heading"><div><h2>Registro de entregas</h2><p>Seleccioná una parada para revisar o cambiar su estado.</p></div></div><div className="courier-delivery-status-list">{packages.map(pkg => <article className="courier-delivery-stop-row" key={pkg.id}><div className="courier-delivery-status-info"><div className="courier-delivery-stop-heading"><strong>{pkg.recipient || "Destinatario sin nombre"}</strong><span className={`courier-status courier-delivery-state-${deliveryStatusTone(pkg.status)}`}>{pkg.status || "Pendiente"}</span></div><small>{pkg.tracking}</small><p>{pkg.address}</p></div><button type="button" className="courier-open-delivery-record" onClick={() => openResult(pkg, pkg.status === "Ausente" ? "Destinatario ausente" : pkg.status || "Pendiente")}>Ir al registro</button></article>)}{!packages.length && <EmptyState title="No hay paquetes" text="Los paquetes asignados aparecerán acá."/>}</div></>}

      {activeSection === "proofs" && <><div className="courier-section-heading"><div><h2>Comprobantes</h2><p>Fotografía, receptor, fecha y ubicación de las entregas.</p></div></div><Proofs packages={packages} demoMode={demoMode}/></>}

      {activeSection === "history" && <><div className="courier-section-heading"><div><h2>Historial de jornadas</h2><p>Entregas, devoluciones e incidencias registradas.</p></div></div>{(!historyAvailable || !shiftsAvailable) && !demoMode && <div className="courier-alert">Para guardar jornadas e historial completos, aplicá las migraciones de operaciones y jornadas indicadas en README.md.</div>}<History events={events} packages={packages} shifts={shiftSessions}/></>}

      {activeSection === "profile" && <>
        <div className="courier-section-heading"><div><h2>Mi perfil</h2><p>Datos del chofer y registro de encomiendas.</p></div></div>
        <div className="courier-profile-card"><div className="courier-avatar">{driver?.name?.trim().charAt(0).toUpperCase() || "R"}</div><div className="courier-profile-grid"><ProfileField label="Nombre" value={driver?.name}/><ProfileField label="Correo" value={profile.email}/><ProfileField label="Teléfono" value={driver?.phone}/><ProfileField label="Vehículo" value={driver?.vehicle}/><ProfileField label="Patente" value={driver?.plate}/><ProfileField label="Capacidad" value={driver?.capacity ? `${driver.capacity} paquetes` : "Sin configurar"}/><ProfileField label="Horarios" value={driver?.schedule}/></div></div>
        <section className="courier-profile-register"><div className="courier-profile-register-heading"><div><span className="courier-kicker">ACTIVIDAD</span><h3>Registro de encomiendas</h3></div><div className="courier-monthly-count"><small>Entregadas este mes</small><strong>{monthlyDeliveredCount}</strong></div></div>{!demoMode && !shiftsAvailable && <p className="courier-error">No se pudo cargar el registro de jornadas.</p>}<WorkdayRegister shifts={shiftSessions} events={events}/></section>
      </>}
    </main>
    <nav className="courier-bottom-nav">{visibleNav.map(([id, title, icon]) => <button key={id} className={section === id ? "is-current" : ""} onClick={() => id === "scanner" ? openScanner() : setSection(id)}><span>{icon}</span><small>{title}</small></button>)}</nav>

    {deliveryPackage && <div className="courier-modal-backdrop" role="presentation"><form className="courier-delivery-form" onSubmit={async event => {
      event.preventDefault();
      const isDelivered = resultStatus === "Entregado";
      if (resultStatus === "Pendiente" || resultStatus === "En reparto") { const saved = await savePackageStatus(deliveryPackage, resultStatus); if (saved) setDeliveryPackage(null); return; }
      if (isDelivered && !demoMode && ((!receiverPhoto && !deliveryPackage.proof_photo_path) || !receiverDocument.trim())) { setError("Completá la foto y el documento para confirmar la entrega."); return; }
      recordResult(deliveryPackage, resultStatus, { receiverType, receiverName: receiverType === "Titular" ? deliveryPackage.recipient : receiverName.trim(), receiverDocument: receiverDocument.trim(), photo: receiverPhoto, note: deliveryNote.trim() });
    }}>
      <div className="courier-modal-heading"><div><span className="courier-kicker">{deliveryPackage.tracking}</span><h2>Registrar entrega</h2></div><button type="button" className="courier-close" onClick={() => setDeliveryPackage(null)}>×</button></div>
      <p className="courier-recipient-line"><strong>{deliveryPackage.recipient}</strong><br/>{deliveryPackage.address}{deliveryPackage.phone && <> · <a href={`tel:${deliveryPackage.phone}`}>{deliveryPackage.phone}</a></>}</p>
      <label>Resultado<select value={resultStatus} onChange={event => setResultStatus(event.target.value)}>{DELIVERY_STATUSES.map(status => <option key={status}>{status}</option>)}</select></label>
      {resultStatus === "Entregado" && <>
        <label>¿Quién recibe?<select value={receiverType} onChange={event => { const type = event.target.value; setReceiverType(type); setReceiverName(type === "Titular" ? deliveryPackage.recipient : ""); }}><option>Titular</option><option>Familiar</option><option>Vecino</option><option>Portero</option><option>Otro</option></select></label>
        {receiverType !== "Titular" && <label>Nombre de quien recibe<input required value={receiverName} onChange={event => setReceiverName(event.target.value)}/></label>}
        <label>Documento<input required={!demoMode} inputMode="numeric" value={receiverDocument} onChange={event => setReceiverDocument(event.target.value)}/></label>
        <label>Fotografía de entrega<input required={!demoMode && !deliveryPackage.proof_photo_path} type="file" accept="image/*" capture="environment" onChange={event => setReceiverPhoto(event.target.files?.[0] || null)}/></label>{deliveryPackage.proof_photo_path && !receiverPhoto && <p className="courier-proof-hint">Ya hay una fotografía guardada; podés elegir otra para reemplazarla.</p>}
        <p className="courier-proof-hint">La fecha, hora y ubicación se registran al guardar.</p>
      </>}
      <label>Nota de la visita<textarea rows="2" value={deliveryNote} onChange={event => setDeliveryNote(event.target.value)} placeholder="Detalle opcional"/></label>
      {error && <p className="courier-error" role="alert">{error}</p>}
      <div className="courier-delivery-form-actions"><button type="button" onClick={() => setDeliveryPackage(null)} disabled={busyPackageId === deliveryPackage.id}>Cancelar</button><button type="submit" className="courier-submit" disabled={busyPackageId === deliveryPackage.id}>{busyPackageId === deliveryPackage.id ? "Guardando…" : "Guardar resultado"}</button></div>
    </form></div>}
    {scannerOpen && <PackageScanner onClose={() => setScannerOpen(false)} onResult={handleScanned}/>}
  </div>;
}

function Metric({ label, value, tone, onClick }) { return <button className={`courier-metric tone-${tone}`} onClick={onClick}><span>{label}</span><strong>{value}</strong><small>paquetes</small></button>; }
function PackageRow({ pkg, number, onResult }) { return <article className="courier-package-row"><div className="courier-package-order">{number ?? "•"}</div><div className="courier-package-details"><div className="courier-package-title"><strong>{pkg.recipient}</strong><span className={`courier-status status-${STATUS_CLASS[pkg.status] || "pending"}`}>{pkg.status}</span></div><p>{pkg.address}{pkg.zone ? ` · ${pkg.zone}` : ""}</p><small>{pkg.tracking}{pkg.phone && <> · <a href={`tel:${pkg.phone}`}>{pkg.phone}</a></>}</small><div className="courier-package-buttons">{Number.isFinite(pkg.lat) && Number.isFinite(pkg.lon) && <a target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${pkg.lat},${pkg.lon}&travelmode=driving`}>Navegar ↗</a>}{pkg.status !== "Entregado" && <button onClick={() => onResult(pkg)}>{pkg.status === "Pendiente" ? "Registrar visita" : "Resultado"}</button>}</div></div></article>; }
function RouteCards({ routeItems, onOpenResult, onOptimize }) { if (!routeItems.length) return <EmptyState title="Sin recorridos asignados" text="Cuando administración te asigne un recorrido, lo vas a ver acá."/>; return <div className="courier-route-grid">{routeItems.map(route => <section className="courier-route-card" key={route.id}><div className="courier-route-heading"><div><span className="courier-kicker">RECORRIDO</span><h3>{route.name}</h3></div><span>{route.items.filter(pkg => pkg.status !== "Entregado").length} pendientes</span></div><div className="courier-route-summary">{route.items.length} paquetes · {route.items.filter(pkg => pkg.status === "Entregado").length} entregados</div><div className="courier-route-buttons"><button onClick={() => onOptimize(route)}>Optimizar / navegar</button>{route.items[0] && <button onClick={() => onOpenResult(route.items.find(pkg => pkg.status !== "Entregado") || route.items[0])}>Continuar recorrido</button>}</div></section>)}</div>; }
function CourierMap({ stops, selectedStopId, onSelectStop, onOpenResult }) {
  const selectedStop = stops.find(pkg => pkg.id === selectedStopId) || null;
  const located = stops.filter(pkg => Number.isFinite(pkg.lat) && Number.isFinite(pkg.lon));
  const center = located.length ? [located[0].lat, located[0].lon] : [-31.4167, -64.1833];
  const selectedNumber = selectedStop ? stops.findIndex(stop => stop.id === selectedStop.id) + 1 : 0;
  return <>
    <div className="courier-map-wrap">{located.length ? <MapContainer center={center} zoom={12} scrollWheelZoom style={{ height: "100%", width: "100%" }}>
      <TileLayer attribution="&copy; OpenStreetMap contributors" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"/>
      {located.length > 1 && <Polyline positions={located.map(pkg => [pkg.lat, pkg.lon])} pathOptions={{ color: "#3478f6", weight: 4, opacity: .7 }}/>}
      {located.map(pkg => <Marker key={pkg.id} position={[pkg.lat, pkg.lon]} eventHandlers={{ click: () => onSelectStop(pkg) }} icon={L.divIcon({ className: `courier-map-marker ${pkg.status === "Entregado" ? "is-delivered" : ["Ausente", "Domicilio cerrado", "Destinatario ausente", "Rechazado", "Dirección incorrecta", "Reprogramado"].includes(pkg.status) ? "is-failed" : "is-pending"}`, html: `<span>${stops.findIndex(stop => stop.id === pkg.id) + 1}</span>`, iconSize: [32, 32], iconAnchor: [16, 16] })}/>) }
    </MapContainer> : <div className="courier-map-empty"><strong>Las direcciones todavía no tienen ubicación</strong><p>El mapa aparece cuando administración ubique las direcciones de los paquetes.</p></div>}</div>
    {selectedStop && <section className="courier-map-stop-card" aria-live="polite">
      <div className="courier-map-stop-number">{selectedNumber}</div>
      <div className="courier-map-stop-info"><div className="courier-map-stop-heading"><strong>{selectedStop.recipient}</strong><span className={`courier-status status-${STATUS_CLASS[selectedStop.status] || "pending"}`}>{selectedStop.status}</span></div>
        <p>{selectedStop.address}</p><small>Parada {selectedNumber} · Seguimiento: {selectedStop.tracking}</small>
      </div>
      <div className="courier-map-stop-actions"><a className="courier-map-popup-nav" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${selectedStop.lat},${selectedStop.lon}`}>Navegar con Google Maps ↗</a>
        {selectedStop.status !== "Entregado" && <button type="button" className="courier-map-popup-delivery" onClick={() => onOpenResult(selectedStop)}>Registrar entrega</button>}
      </div>
    </section>}
  </>;
}
function History({ events, packages, shifts }) {
  if (!events.length && !shifts.length) return <EmptyState title="Todavía no hay actividad" text="Tus jornadas, entregas, devoluciones e incidencias van a aparecer acá."/>;
  return <div className="courier-history-days">
    {!!shifts.length && <section><h3>Jornadas<small>{shifts.length} registradas</small></h3><div className="courier-shift-history">{shifts.map(shift => {
      const shiftEvents = events.filter(event => {
        const time = new Date(event.occurred_at).getTime();
        return time >= new Date(shift.started_at).getTime() && (!shift.ended_at || time <= new Date(shift.ended_at).getTime());
      });
      return <article key={shift.id}><div><strong>{new Date(shift.started_at).toLocaleDateString("es-AR", { dateStyle: "full" })}</strong><span>{shift.ended_at ? "Finalizada" : "En curso"}</span></div><small>{new Date(shift.started_at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}{shift.ended_at ? ` – ${new Date(shift.ended_at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}` : " – ahora"}</small><p>{shiftEvents.length} movimientos · {shiftEvents.filter(event => event.status === "Entregado").length} entregados · {shiftEvents.filter(event => event.status !== "Entregado" && event.status !== "En reparto").length} incidencias</p></article>;
    })}</div></section>}
    {!!events.length && <section><h3>Actividad de paquetes<small>{events.length} movimientos</small></h3><div className="courier-history-list">{events.map(event => { const pkg = packages.find(item => item.id === event.package_id); return <article key={event.id}><span className={`courier-status status-${STATUS_CLASS[event.status] || "active"}`}>{event.status}</span><strong>{pkg?.recipient || event.package_id}</strong><small>{pkg?.tracking || "Paquete"} · {new Date(event.occurred_at).toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short" })}</small>{event.note && <p>{event.note}</p>}{event.latitude != null && event.longitude != null && <a target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${event.latitude},${event.longitude}`}>Ver ubicación registrada ↗</a>}</article>; })}</div></section>}
  </div>;
}
function Proofs({ packages, demoMode }) { const delivered = packages.filter(pkg => pkg.status === "Entregado").sort((a, b) => (b.delivery_attempted_at || "").localeCompare(a.delivery_attempted_at || "")); const [message, setMessage] = useState(""); async function openFile(path) { const { data, error } = await supabase.storage.from("delivery-proofs").createSignedUrl(path, 60); if (error) setMessage(error.message); else window.open(data.signedUrl, "_blank", "noopener,noreferrer"); } if (!delivered.length) return <EmptyState title="Todavía no hay comprobantes" text="Al confirmar una entrega, su evidencia aparece en esta sección."/>; return <><div className="courier-proof-list">{delivered.map(pkg => <article key={pkg.id}><div><span className="courier-status status-delivered">Entregado</span><h3>{pkg.recipient}</h3><small>{pkg.tracking} · {pkg.delivery_attempted_at ? new Date(pkg.delivery_attempted_at).toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short" }) : "Fecha no disponible"}</small><p>{pkg.receiver_name ? `Recibió: ${pkg.receiver_name}` : "Receptor sin registrar"}{pkg.receiver_document ? ` · DNI ${pkg.receiver_document}` : ""}</p>{demoMode && <small>Comprobante de muestra; no hay archivos guardados.</small>}</div>{!demoMode && <div className="courier-proof-actions">{pkg.proof_photo_path && <button onClick={() => openFile(pkg.proof_photo_path)}>Ver fotografía ↗</button>}{pkg.delivery_lat != null && pkg.delivery_lon != null && <a target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${pkg.delivery_lat},${pkg.delivery_lon}`}>Ver GPS ↗</a>}</div>}</article>)}</div>{message && <p className="courier-error">{message}</p>}</>; }
function WorkdayRegister({ shifts, events }) {
  if (!shifts.length) return <EmptyState title="Todavía no hay jornadas registradas" text="Las jornadas finalizadas aparecerán acá automáticamente."/>;
  const now = Date.now();
  return <div className="courier-workday-list">{shifts.map(shift => {
    const start = new Date(shift.started_at).getTime();
    const end = shift.ended_at ? new Date(shift.ended_at).getTime() : now;
    const delivered = events.filter(event => event.status === "Entregado" && new Date(event.occurred_at).getTime() >= start && new Date(event.occurred_at).getTime() <= end).length;
    return <article key={shift.id}><div className="courier-workday-field"><small>Inicio</small><strong>{new Date(shift.started_at).toLocaleDateString("es-AR")} · {new Date(shift.started_at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}</strong></div><div className="courier-workday-field"><small>Finalización</small><strong>{shift.ended_at ? `${new Date(shift.ended_at).toLocaleDateString("es-AR")} · ${new Date(shift.ended_at).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}` : "En curso"}</strong></div><div className="courier-workday-field courier-workday-delivered"><small>Encomiendas entregadas</small><strong>{delivered}</strong></div></article>;
  })}</div>;
}
function ProfileField({ label, value }) { return <div><small>{label}</small><strong>{value || "Sin configurar"}</strong></div>; }
function EmptyState({ title, text }) { return <div className="courier-empty-card"><strong>{title}</strong><p>{text}</p></div>; }
