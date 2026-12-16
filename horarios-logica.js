// Lógica pura (sin Firebase ni DOM) de la pestaña Horarios. Se puede probar con node.
// Los horarios los publica el puente desde el sistema de asistencia; acá solo se interpretan.

const DIAS_CORTOS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const NOVEDADES = ["V", "E", "ILT", "S", "LSG", "L"];
// Mismo criterio que el sistema de asistencia al confirmar la semana:
// P (presente) y FT (franco trabajado) cuentan como día trabajado.
const TRABAJA = ["P", "FT"];

// Fechas ISO (AAAA-MM-DD) calculadas en UTC para no depender de la zona horaria.
function aUTC(iso) { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); }
function deUTC(ms) { return new Date(ms).toISOString().slice(0, 10); }

export function sumarDias(iso, n) { return deUTC(aUTC(iso) + n * 86400000); }

export function lunesDe(iso) {
  const dow = (new Date(aUTC(iso)).getUTCDay() + 6) % 7; // lunes = 0
  return sumarDias(iso, -dow);
}

export function diasDeSemana(lunesISO) {
  return Array.from({ length: 7 }, (_, i) => sumarDias(lunesISO, i));
}

export function hoyISO(ahora = new Date()) {
  const p = n => String(n).padStart(2, "0");
  return `${ahora.getFullYear()}-${p(ahora.getMonth() + 1)}-${p(ahora.getDate())}`;
}

export function nombreDia(iso) { return DIAS_CORTOS[(new Date(aUTC(iso)).getUTCDay() + 6) % 7]; }
export function fechaCorta(iso) { const [, m, d] = iso.split("-"); return `${Number(d)}/${Number(m)}`; }
export function rangoSemana(lunesISO) { return `${fechaCorta(lunesISO)} al ${fechaCorta(sumarDias(lunesISO, 6))}`; }

export function trabaja(est) { return TRABAJA.includes(est); }

// Cómo se muestra cada estado de una celda (TM o TN).
export function presentarEstado(est) {
  if (est === "P") return { txt: "●", clase: "h-p", ayuda: "Trabaja" };
  if (est === "FT") return { txt: "FT", clase: "h-p h-ft", ayuda: "Franco trabajado" };
  if (est === "-") return { txt: "·", clase: "h-no", ayuda: "No trabaja en este turno" };
  if (est === "F" || est === "FD") return { txt: est, clase: "h-f", ayuda: "Franco" };
  if (NOVEDADES.includes(est)) return { txt: est, clase: "h-nov", ayuda: "Novedad: " + est };
  if (est == null || est === "") return { txt: "", clase: "h-vacio", ayuda: "Sin dato" };
  return { txt: String(est), clase: "h-otro", ayuda: "Estado: " + est };
}

// Cantidad de mozos que trabajan en cada turno ese día.
export function totalesDia(doc, fecha) {
  const t = { TM: 0, TN: 0 };
  for (const m of doc.mozos) {
    const d = m.dias && m.dias[fecha];
    if (!d) continue;
    if (trabaja(d.TM)) t.TM++;
    if (trabaja(d.TN)) t.TN++;
  }
  return t;
}

// ¿El documento tiene la forma esperada? Evita dibujar datos corruptos.
export function validarDoc(doc) {
  if (!doc || !Array.isArray(doc.mozos)) return false;
  return doc.mozos.every(m => m && typeof m.nombre === "string" && m.dias && typeof m.dias === "object");
}

// Texto "hace X" y bandera de dato viejo. El puente corre cada 10 min de 10 a 22 (el hueco más largo es nocturno, de 12 h);
// si pasaron más de `umbralHoras` sin correr, probablemente la PC está apagada o falló.
export function frescura(ms, ahoraMs = Date.now(), umbralHoras = 13) {
  if (!ms) return { texto: "sin registro", viejo: true };
  const min = Math.max(0, Math.round((ahoraMs - ms) / 60000));
  let texto;
  if (min < 1) texto = "recién";
  else if (min < 60) texto = `hace ${min} min`;
  else if (min < 48 * 60) texto = `hace ${Math.round(min / 60)} h`;
  else texto = `hace ${Math.round(min / 1440)} días`;
  return { texto, viejo: min > umbralHoras * 60 };
}

// Traduce un error de Firestore a un mensaje claro. Nunca se confunde "error" con "sin datos".
export function mensajeError(e) {
  const code = (e && e.code) || "";
  if (code === "permission-denied")
    return "No hay permiso para leer los horarios. Hay que habilitar la colección horarios_asistencia (solo lectura) en las reglas de Firestore.";
  if (code === "unavailable" || /offline/i.test((e && e.message) || ""))
    return "Sin conexión: no se pudieron leer los horarios. La app sigue funcionando normalmente.";
  return "No se pudieron leer los horarios" + (code ? " (" + code + ")" : "") + ". La app sigue funcionando normalmente.";
}

// ── Vínculo entre empleados de asistencia y mozos de la app ───────────────────────────
// Misma regla que usa el puente (vincular_mozos.py): todas las palabras del nombre cargado
// en la app deben aparecer, como inicio de palabra, en el nombre completo de asistencia.
export function normalizar(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean);
}

export function coincideNombre(tokensApp, tokensEmp) {
  return tokensApp.length > 0 &&
    tokensApp.every(x => tokensEmp.some(w => w === x || (x.length >= 3 && w.startsWith(x))));
}

// empleados: [{empleadoId, nombre}] (los de la semana publicada)
// mozosApp:  [{id, nombre, empleadoId?}] (colección mozos)
// Devuelve Map empleadoId -> { estado: "vinculado"|"sugerido"|"ambiguo"|"sin", nombreApp?, idMozo? }
// Un mozo ya vinculado a un empleado no se propone para otro. Nada de esto escribe datos.
export function calcularVinculos(empleados, mozosApp) {
  const res = new Map();
  const porEmpleado = new Map();
  mozosApp.forEach(m => { if (m.empleadoId != null) porEmpleado.set(m.empleadoId, m); });
  const libres = mozosApp.filter(m => m.empleadoId == null && normalizar(m.nombre).length > 0);
  empleados.forEach(e => {
    const ya = porEmpleado.get(e.empleadoId);
    if (ya) { res.set(e.empleadoId, { estado: "vinculado", nombreApp: ya.nombre, idMozo: ya.id }); return; }
    const te = normalizar(e.nombre);
    const cand = libres.filter(m => coincideNombre(normalizar(m.nombre), te));
    if (cand.length === 1) res.set(e.empleadoId, { estado: "sugerido", nombreApp: cand[0].nombre, idMozo: cand[0].id });
    else if (cand.length > 1) res.set(e.empleadoId, { estado: "ambiguo", nombreApp: cand.map(c => c.nombre).join(" / ") });
    else res.set(e.empleadoId, { estado: "sin" });
  });
  // El mismo mozo propuesto para dos empleados distintos no es una sugerencia confiable
  const veces = {};
  res.forEach(v => { if (v.estado === "sugerido") veces[v.idMozo] = (veces[v.idMozo] || 0) + 1; });
  res.forEach((v, k) => { if (v.estado === "sugerido" && veces[v.idMozo] > 1) res.set(k, { estado: "ambiguo", nombreApp: v.nombreApp }); });
  return res;
}

export function resumenVinculos(vinculos) {
  const r = { vinculado: 0, sugerido: 0, ambiguo: 0, sin: 0 };
  vinculos.forEach(v => { r[v.estado]++; });
  return r;
}

// Mozos de la app que no quedaron asociados a ningún empleado (ni vinculados ni sugeridos)
export function mozosSinEmpleado(mozosApp, vinculos) {
  const usados = new Set();
  vinculos.forEach(v => { if (v.idMozo) usados.add(v.idMozo); });
  return mozosApp.filter(m => !usados.has(m.id));
}

// ── Verificaciones previas a escribir un vínculo (puras, sin red) ───────────────────────
// Se aplican sobre una lectura FRESCA de la colección mozos, justo antes de guardar, para no
// pisar un cambio hecho desde otro dispositivo.
export function verificarVincular(mozosApp, idMozo, emp) {
  const m = mozosApp.find(x => x.id === idMozo);
  if (!m) return { ok: false, motivo: "El mozo ya no existe en la app." };
  if (m.empleadoId != null && m.empleadoId !== emp.empleadoId)
    return { ok: false, motivo: `"${m.nombre}" ya está vinculado a otro empleado.` };
  const otro = mozosApp.find(x => x.empleadoId === emp.empleadoId && x.id !== idMozo);
  if (otro) return { ok: false, motivo: `"${emp.nombre}" ya está vinculado al mozo "${otro.nombre}".` };
  return { ok: true, mozo: m, yaEstaba: m.empleadoId === emp.empleadoId };
}

export function verificarDesvincular(mozosApp, idMozo, emp) {
  const m = mozosApp.find(x => x.id === idMozo);
  if (!m) return { ok: false, motivo: "El mozo ya no existe en la app." };
  if (m.empleadoId !== emp.empleadoId)
    return { ok: false, motivo: `"${m.nombre}" ya no está vinculado a ese empleado.` };
  return { ok: true, mozo: m };
}

// lista: [{ emp: {empleadoId, nombre}, idMozo }]. Todo o nada: si una falla, no se escribe ninguna.
export function verificarLote(lista, mozosApp) {
  const mozos = new Set(), emps = new Set();
  for (const it of lista) {
    if (mozos.has(it.idMozo) || emps.has(it.emp.empleadoId))
      return { ok: false, motivo: "La lista repite un mozo o un empleado." };
    mozos.add(it.idMozo); emps.add(it.emp.empleadoId);
    const r = verificarVincular(mozosApp, it.idMozo, it.emp);
    if (!r.ok) return r;
  }
  return { ok: true };
}
