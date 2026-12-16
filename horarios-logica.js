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

// Texto "hace X" y bandera de dato viejo. El puente corre cada pocos minutos;
// si pasaron más de `umbralHoras` sin correr, probablemente la PC está apagada o falló.
export function frescura(ms, ahoraMs = Date.now(), umbralHoras = 3) {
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
