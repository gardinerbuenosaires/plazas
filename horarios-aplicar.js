// Etapa 2: usar los horarios de asistencia para SUGERIR la disponibilidad de los mozos.
//
// Garantías (esto corre sobre una base en producción):
//  - Es solo una sugerencia: si algo falla (sin red, sin dato, dato dudoso, interruptor apagado),
//    NO se cambia nada y "Liberar todo" funciona exactamente como antes.
//  - Interruptor por turno, APAGADO de fábrica (meta/horariosConfig). Se prende y apaga desde el panel
//    de Personal. El botón "Aplicar horarios de hoy" funciona aunque esté apagado (prueba manual).
//  - Solo se escribe un campo por mozo: disponible_<turno>, y solo en mozos vinculados con dato válido.
//    Barra, peones, restricciones y plazas fijas no se tocan.
//  - Cada aplicación guarda qué cambió (meta/horariosUndo_<turno>) para poder deshacerla.
//  - Es un archivo aparte: si fallara, rotaplaza.js sigue funcionando igual.
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, doc, collection, getDocFromServer, getDocsFromServer, setDoc, writeBatch, deleteDoc
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { firebaseConfig } from "./config.js";
import {
  diaOperativo, lunesDe, planificarDisponibilidad, resumenPlan, planDeshacer, validarDoc
} from "./horarios-logica.js";

const ESPERA_LECTURA_MS = 6000;
const ESPERA_ESCRITURA_MS = 12000;
let db = null;

function firestore() {
  if (!db) db = getFirestore(getApps().length ? getApp() : initializeApp(firebaseConfig));
  return db;
}
function conTiempo(promesa, ms, que) {
  return Promise.race([promesa, new Promise((_, rej) => setTimeout(() => rej(new Error("tiempo agotado: " + que)), ms))]);
}
// Contexto que registra rotaplaza.js (turno, mozos cargados, asignaciones y cómo liberar una).
function ctx() { return typeof window.horariosCtx === "function" ? window.horariosCtx() : null; }

async function leerConfig() {
  const s = await conTiempo(getDocFromServer(doc(firestore(), "meta", "horariosConfig")), ESPERA_LECTURA_MS, "configuración");
  return s.exists() ? s.data() : {};
}
async function leerUndo(turno) {
  const s = await conTiempo(getDocFromServer(doc(firestore(), "meta", "horariosUndo_" + turno)), ESPERA_LECTURA_MS, "último cambio");
  return s.exists() ? s.data() : null;
}

// Arma el plan para hoy. Devuelve null si no hay que (o no se puede) proponer nada.
// forzar=true ignora el interruptor (botón manual). Con forzar los errores se propagan para mostrarlos.
async function preparar({ turno, mozos, ahora = new Date(), forzar = false } = {}) {
  if (!turno || !Array.isArray(mozos)) return null;
  if (!forzar) {
    const cfg = await leerConfig();
    if (cfg[turno] !== true) return null;
  }
  const fecha = diaOperativo(ahora, turno);
  const lunes = lunesDe(fecha);
  const [sem, est] = await Promise.all([
    conTiempo(getDocFromServer(doc(firestore(), "horarios_asistencia", "semana_" + lunes)), ESPERA_LECTURA_MS, "horarios"),
    conTiempo(getDocFromServer(doc(firestore(), "horarios_asistencia", "_estado")), ESPERA_LECTURA_MS, "estado del puente").catch(() => null),
  ]);
  if (!sem.exists()) { if (forzar) throw new Error("No hay horarios publicados para la semana del " + lunes + "."); return null; }
  const d = sem.data();
  if (!validarDoc(d)) { if (forzar) throw new Error("El horario publicado no tiene el formato esperado."); return null; }
  const plan = planificarDisponibilidad(d, fecha, turno, mozos);
  if (!plan) { if (forzar) throw new Error("El horario publicado parece incompleto: no se propone nada."); return null; }
  let ultimo = null;
  if (est && est.exists()) { const e = est.data(); ultimo = e.ultimaCorrida && e.ultimaCorrida.toMillis ? e.ultimaCorrida.toMillis() : null; }
  plan.texto = resumenPlan(plan, Date.now(), typeof ultimo === "number" ? ultimo : null);
  return plan;
}

// Escribe el plan: un campo por mozo + el registro para deshacer, todo en un lote (todo o nada).
async function aplicar(plan) {
  const cambios = [...plan.habilitar, ...plan.deshabilitar];
  if (!cambios.length) return { desactivados: [] };
  const d = firestore();
  const lote = writeBatch(d);
  const key = "disponible_" + plan.turno;
  cambios.forEach(c => lote.set(doc(d, "mozos", c.id), { [key]: c.despues }, { merge: true }));
  lote.set(doc(d, "meta", "horariosUndo_" + plan.turno), {
    ts: Date.now(), fecha: plan.fecha, turno: plan.turno,
    cambios: cambios.map(c => ({ id: c.id, nombre: c.nombre, antes: c.antes, despues: c.despues })),
  });
  await conTiempo(lote.commit(), ESPERA_ESCRITURA_MS, "guardar");
  return { desactivados: plan.deshabilitar.map(c => c.id) };
}

async function deshacer(turno) {
  const undo = await leerUndo(turno);
  if (!undo || !Array.isArray(undo.cambios) || !undo.cambios.length) throw new Error("No hay nada para deshacer.");
  const d = firestore();
  const snap = await conTiempo(getDocsFromServer(collection(d, "mozos")), ESPERA_LECTURA_MS * 2, "mozos");
  const actuales = snap.docs.map(x => ({ id: x.id, ...x.data() }));
  const { restaurar, omitidos } = planDeshacer(undo, actuales);
  const key = "disponible_" + turno;
  const lote = writeBatch(d);
  restaurar.forEach(c => lote.set(doc(d, "mozos", c.id), { [key]: c.antes }, { merge: true }));
  lote.delete(doc(d, "meta", "horariosUndo_" + turno));
  await conTiempo(lote.commit(), ESPERA_ESCRITURA_MS, "deshacer");
  return { restaurados: restaurar.length, omitidos: omitidos.length };
}

async function setActivo(turno, valor) {
  await conTiempo(setDoc(doc(firestore(), "meta", "horariosConfig"), { [turno]: !!valor, actualizado: Date.now() }, { merge: true }), ESPERA_ESCRITURA_MS, "interruptor");
}

// Interruptor de la confirmación automática de la rotación (13:00 mañana / 21:00 noche). Lo lee rotaplaza.js.
async function setAuto(turno, valor) {
  await conTiempo(setDoc(doc(firestore(), "meta", "horariosConfig"), { ["auto_" + turno]: !!valor, actualizado: Date.now() }, { merge: true }), ESPERA_ESCRITURA_MS, "interruptor");
}

// Quita las asignaciones de los mozos que se deshabilitaron (igual que toggleMozo).
async function liberarAsignaciones(ids) {
  const c = ctx(); if (!c || !ids.length) return 0;
  let n = 0;
  for (const [slotId, a] of Object.entries(c.asignaciones || {})) if (ids.includes(a.mozoId)) { await c.borrarAsig(slotId); n++; }
  return n;
}

// ── Panel en Personal ─────────────────────────────────────────────────────────────────────────
function el(tag, props = {}, ...hijos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v; else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (k === "style") n.style.cssText = v; else n.setAttribute(k, v);
  }
  hijos.flat().forEach(h => h != null && n.append(h));
  return n;
}

let ocupado = false;
async function pintarPanel() {
  const raiz = document.getElementById("horarios-aplicar-root");
  const c = ctx();
  if (!raiz || !c || !c.turno) return;
  const turno = c.turno;
  let cfg = null, undo = null, errLectura = false;
  try { [cfg, undo] = await Promise.all([leerConfig(), leerUndo(turno)]); } catch (e) { errLectura = true; console.warn("[horarios-aplicar]", e); }
  const activo = cfg && cfg[turno] === true;
  const msg = el("div", { style: "font-size:12px;margin-top:6px;min-height:16px;color:var(--text2)" });
  const decir = (t, ok) => { msg.textContent = t; msg.style.color = ok ? "var(--green2)" : "#e8903a"; };
  const ejecutar = async (fn) => {
    if (ocupado) return; ocupado = true; raiz.style.opacity = ".6";
    try { await fn(); } catch (e) { console.warn("[horarios-aplicar]", e); decir("No se pudo: " + (e && e.message ? e.message : e), false); }
    finally { ocupado = false; raiz.style.opacity = ""; }
  };
  const btnAplicar = el("button", { class: "btn btn-gold", text: "Aplicar horarios de hoy", onclick: () => ejecutar(async () => {
    const cc = ctx(); const plan = await preparar({ turno, mozos: cc.mozos, forzar: true });
    if (!plan.habilitar.length && !plan.deshabilitar.length) { decir("Sin cambios: la disponibilidad ya coincide con el horario.", true); return; }
    // Avisar si hay mozos con plaza asignada en la plaza actual: al deshabilitarlos se les libera (como "Desactivar").
    const asig = Object.values(cc.asignaciones || {});
    const conPlaza = plan.deshabilitar.filter(x => asig.some(a => a.mozoId === x.id)).map(x => x.nombre);
    const aviso = conPlaza.length ? "\n\n⚠ Estos mozos tienen plaza asignada ahora y se les va a liberar (queda vacía): " + conPlaza.join(", ") : "";
    if (!confirm(plan.texto + aviso + "\n\n¿Aplicar estos cambios?")) return;
    const r = await aplicar(plan); const lib = await liberarAsignaciones(r.desactivados);
    decir("Aplicado: " + plan.habilitar.length + " habilitados, " + plan.deshabilitar.length + " deshabilitados" + (lib ? " (" + lib + " asignaciones liberadas)" : "") + ".", true);
    pintarPanel();
  }) });
  const btnInt = el("button", { class: "btn " + (activo ? "btn-gold" : "btn-green"), text: activo ? "Apagar" : "Encender", onclick: () => ejecutar(async () => {
    if (!confirm(activo ? "¿Apagar? 'Liberar todo' vuelve a funcionar como siempre." : "¿Encender? Al usar 'Liberar todo' se propondrá la disponibilidad según los horarios, con un resumen para confirmar.")) return;
    await setActivo(turno, !activo); pintarPanel();
  }) });
  const auto = cfg && cfg["auto_" + turno] === true;
  const corte = turno === "manana" ? "13:00" : "21:00";
  const btnAuto = el("button", { class: "btn " + (auto ? "btn-gold" : "btn-green"), text: auto ? "Apagar" : "Encender", onclick: () => ejecutar(async () => {
    if (!confirm(auto ? "¿Apagar la confirmación automática?"
      : "¿Encender? Desde las " + corte + ", si la plaza está completa y sin confirmar, se confirma sola (igual que el botón Confirmar). Si falta alguna plaza, no se confirma. Al limpiar con 'Liberar todo', una plaza anterior completa y sin confirmar se guarda antes en el historial.")) return;
    await setAuto(turno, !auto); pintarPanel();
  }) });
  const hs = undo ? new Date(undo.ts).toLocaleString("es-AR", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "";
  const btnUndo = undo ? el("button", { class: "btn btn-ghost", text: "Deshacer la última aplicación (" + hs + ")", onclick: () => ejecutar(async () => {
    if (!confirm("¿Volver la disponibilidad de " + undo.cambios.length + " mozos a como estaba antes de la última aplicación (" + hs + ")?\nLos que hayas cambiado a mano después no se tocan.")) return;
    const r = await deshacer(turno);
    decir("Restaurados " + r.restaurados + (r.omitidos ? " · sin tocar " + r.omitidos + " (cambiados a mano después o ya no existen)" : "") + ".", true); pintarPanel();
  }) }) : null;
  raiz.replaceChildren(el("div", { class: "section" },
    el("div", { class: "section-title", text: "🗓️ Horarios de asistencia" }),
    el("div", { style: "font-size:12px;color:var(--text2);margin-bottom:8px", text: errLectura
      ? "No se pudo leer la configuración (sin conexión?). 'Liberar todo' funciona como siempre."
      : "Usar los horarios al limpiar (turno " + (turno === "manana" ? "mañana" : "noche") + "): " + (activo ? "ENCENDIDO" : "apagado") }),
    el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, errLectura ? null : btnInt, btnAplicar, btnUndo),
    errLectura ? null : el("div", { style: "font-size:12px;color:var(--text2);margin:10px 0 6px", text: "Confirmación automática de la rotación a las " + corte + ": " + (auto ? "ENCENDIDA" : "apagada") }),
    errLectura ? null : el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, btnAuto), msg));
}

window.horariosAplicar = { preparar, aplicar, deshacer, setActivo, liberarAsignaciones, pintarPanel };

// Se pinta una vez al cargar; si la app no está lista o hay un error, el panel simplemente no aparece.
function iniciar() {
  const intentar = (n) => { if (ctx() && ctx().turno) pintarPanel().catch(e => console.warn("[horarios-aplicar]", e)); else if (n > 0) setTimeout(() => intentar(n - 1), 500); };
  intentar(20);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
