// Lógica pura (sin Firebase ni DOM) de la confirmación automática de la rotación. Se prueba con node.
//
// Regla: se comporta como el botón "Confirmar". Si la plaza está completa y sin confirmar, se guarda;
// si no se puede confirmar (faltan plazas, no hay datos cargados, ya estaba confirmada), no se hace nada.

const pad = n => String(n).padStart(2, "0");

// Período de un turno al que pertenece un instante (mismo criterio que ejecutarConfirmarRotacion):
// mañana: el día calendario; noche: arranca a las 17:00 (antes de las 02:00 todavía es el de ayer).
export function periodoDe(refMs, turno) {
  const d = new Date(refMs);
  if (turno === "noche" && d.getHours() < 2) d.setDate(d.getDate() - 1);
  d.setHours(turno === "noche" ? 17 : 0, 0, 0, 0);
  const fin = new Date(d); fin.setDate(fin.getDate() + 1);
  return { inicio: d.getTime(), fin: fin.getTime(), clave: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${turno}` };
}

// Hora de corte de la confirmación automática dentro del período: mañana 13:00; noche 21:00.
export function corteAuto(ahoraMs, turno) {
  const p = periodoDe(ahoraMs, turno);
  return p.inicio + (turno === "manana" ? 13 : 4) * 3600000;   // noche: el período arranca a las 17:00 (+4 h = 21:00)
}

// ¿Hay una formación completa y todavía sin confirmar?
// `desde` es el máximo `desde` de las asignaciones (cuándo se generó/armó la plaza).
export function formacionSinConfirmar({ formacionBloqueada, ultimaRotacionId, ocupadas, mozosCargados, slotsTotal, slotsLibres }) {
  return !formacionBloqueada && !ultimaRotacionId && ocupadas > 0 && mozosCargados > 0 && slotsTotal > 0 && slotsLibres === 0;
}

// Decisión para la confirmación automática (13:00 mañana / 21:00 noche).
// Solo confirma la plaza de ESTE período que se armó ANTES del corte: una armada después del corte es
// deliberada y no se confirma sola. Una vieja sin confirmar se resuelve al limpiar ("Liberar todo").
export function debeAutoConfirmar(estado, ahoraMs, turno, desde) {
  if (turno !== "manana" && turno !== "noche") return false;
  if (!formacionSinConfirmar(estado)) return false;
  if (typeof desde !== "number") return false;
  const p = periodoDe(ahoraMs, turno), corte = corteAuto(ahoraMs, turno);
  return ahoraMs >= corte && desde >= p.inicio && desde < corte;
}

// ¿La plaza es de un período anterior al actual? (la olvidada de ayer, no la que se está regenerando hoy)
export function esPlazaVieja(desde, ahoraMs, turno) {
  return typeof desde === "number" && desde < periodoDe(ahoraMs, turno).inicio;
}

// Cuándo se armó la formación (máximo `desde` de las asignaciones); null si no hay dato.
export function desdeFormacion(asignaciones) {
  let max = null;
  for (const a of Object.values(asignaciones || {})) if (a && typeof a.desde === "number" && (max === null || a.desde > max)) max = a.desde;
  return max;
}
