// Pestaña "Horarios": muestra los horarios de mozos publicados por el puente desde el sistema
// de asistencia (colección horarios_asistencia) y permite VINCULAR cada empleado de asistencia
// con su mozo de la app.
//
// Garantías:
//  - No lee nada al iniciar la app: recién consulta cuando se abre la pestaña.
//  - La ÚNICA escritura posible es el campo `empleadoId` de un mozo (agregarlo o quitarlo),
//    siempre con confirmación y verificando antes contra una lectura fresca de la base.
//    Nunca se escribe en horarios_asistencia ni en otros campos del mozo.
//  - Cualquier fallo se muestra dentro de la pestaña; el resto de la app no se entera.
//  - Es un archivo aparte: si fallara, rotaplaza.js sigue funcionando igual.
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, doc, getDoc, collection, getDocsFromServer, updateDoc, deleteField, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { firebaseConfig } from "./config.js";
import {
  lunesDe, sumarDias, diasDeSemana, hoyISO, nombreDia, fechaCorta, rangoSemana,
  presentarEstado, totalesDia, validarDoc, frescura, mensajeError,
  calcularVinculos, resumenVinculos, mozosSinEmpleado, normalizar,
  verificarVincular, verificarDesvincular, verificarLote
} from "./horarios-logica.js";

const COLECCION = "horarios_asistencia";
const TIEMPO_ESCRITURA_MS = 12000;
let db = null;
let semanaActual = null;   // lunes (ISO) de la semana que se está viendo
let pedido = 0;            // para descartar respuestas viejas si se navega rápido
let iniciado = false;
let docActual = null;      // documento de la semana que se está viendo
let infoPuente = { texto: "", viejo: false };
let mozosApp = null;       // mozos de la app, para mostrar y editar el vínculo
let ocupado = false;       // evita dobles toques mientras se verifica o guarda

function firestore() {
  if (!db) {
    // Reutiliza la app que ya inicializó rotaplaza.js (misma sesión y mismo Firestore)
    const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
    db = getFirestore(app);
  }
  return db;
}

function el(tag, props = {}, ...hijos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  hijos.flat().forEach(h => h != null && n.append(h));
  return n;
}

function inyectarEstilos() {
  if (document.getElementById("horarios-estilos")) return;
  const css = `
  #horarios-root .h-barra{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
  #horarios-root .h-rango{font-weight:700;color:var(--gold2);min-width:150px;text-align:center}
  #horarios-root .h-info{font-size:11px;color:var(--text3);margin:2px 0 8px}
  #horarios-root .h-info.h-alerta{color:#e8903a}
  #horarios-root .h-aviso{border:1px solid var(--border);border-radius:8px;padding:10px 12px;font-size:12px;color:var(--text2);background:var(--bg3);margin:8px 0}
  #horarios-root .h-aviso.h-err{border-color:var(--orange);color:#e8903a}
  #horarios-root .h-msg{font-size:12px;margin:4px 0 8px;min-height:16px;color:var(--text2)}
  #horarios-root .h-msg-ok{color:var(--green2)}
  #horarios-root .h-msg-err{color:#e8903a}
  #horarios-root .h-panel{border:1px solid var(--gold);border-radius:8px;background:var(--bg3);padding:10px 12px;margin:8px 0}
  #horarios-root .h-panel-lista{max-height:240px;overflow:auto;font-size:12px;color:var(--text);margin:8px 0;border-top:1px solid var(--border);padding-top:6px}
  #horarios-root .h-panel-lista div{padding:2px 0}
  #horarios-root .h-panel-acc{display:flex;gap:8px;flex-wrap:wrap}
  #horarios-root .h-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:8px}
  #horarios-root table{border-collapse:collapse;font-size:11px;width:100%}
  #horarios-root th,#horarios-root td{border:1px solid var(--border);padding:3px 4px;text-align:center;white-space:nowrap}
  #horarios-root thead th{background:var(--bg3);color:var(--text2);position:sticky;top:0}
  #horarios-root td.h-nombre,#horarios-root th.h-nombre{text-align:left;position:sticky;left:0;background:var(--bg2);z-index:1;min-width:210px;color:var(--text)}
  #horarios-root .h-hoy{box-shadow:inset 0 0 0 1px var(--gold)}
  #horarios-root .h-p{background:rgba(74,143,58,.28);color:var(--green2)}
  #horarios-root .h-ft{background:rgba(201,147,58,.3);color:var(--gold2);font-weight:700}
  #horarios-root .h-no{color:var(--text3)}
  #horarios-root .h-f{background:rgba(143,58,58,.35);color:#e09090;font-weight:700}
  #horarios-root .h-nov{background:rgba(176,90,16,.35);color:#e8903a;font-weight:700}
  #horarios-root .h-otro{background:var(--bg3);color:var(--text2)}
  #horarios-root .h-auto{opacity:.65}
  #horarios-root .h-vinc{font-size:9px;font-weight:400;line-height:1.3;margin-top:1px;display:flex;align-items:center;gap:4px;flex-wrap:wrap}
  #horarios-root .h-vinc-ok{color:var(--green2)}
  #horarios-root .h-vinc-sug{color:var(--gold2)}
  #horarios-root .h-vinc-amb{color:#e8903a}
  #horarios-root .h-vinc-no{color:var(--text3)}
  #horarios-root .h-btn{font-size:9px;padding:1px 6px;border-radius:5px;border:1px solid var(--border2);background:var(--bg3);color:var(--text2);cursor:pointer;font-family:inherit}
  #horarios-root .h-btn:hover{border-color:var(--gold);color:var(--gold2)}
  #horarios-root .h-sel{font-size:9px;max-width:130px;background:var(--bg);color:var(--text2);border:1px solid var(--border2);border-radius:5px;padding:1px 2px;font-family:inherit}
  #horarios-root tfoot td{background:var(--bg3);color:var(--text2);font-weight:600}
  #horarios-root .h-leyenda{display:flex;gap:10px;flex-wrap:wrap;font-size:10px;color:var(--text3);margin-top:8px}
  #horarios-root .h-leyenda span.c{padding:1px 6px;border-radius:4px}`;
  document.head.append(el("style", { id: "horarios-estilos", text: css }));
}

function mostrarAviso(texto, esError) {
  const cont = document.getElementById("horarios-contenido");
  cont.replaceChildren(el("div", { class: "h-aviso" + (esError ? " h-err" : ""), text: texto }));
}

function setMsg(texto, tipo) {
  const m = document.getElementById("horarios-msg");
  if (!m) return;
  m.textContent = texto || "";
  m.className = "h-msg" + (tipo ? " h-msg-" + tipo : "");
}

function armarBarra() {
  const raiz = document.getElementById("horarios-root");
  raiz.replaceChildren(
    el("div", { class: "h-barra" },
      el("button", { class: "btn btn-ghost", text: "◀", onclick: () => ir(-7) }),
      el("span", { class: "h-rango", id: "horarios-rango" }),
      el("button", { class: "btn btn-ghost", text: "▶", onclick: () => ir(7) }),
      el("button", { class: "btn btn-ghost", text: "Hoy", onclick: () => { semanaActual = lunesDe(hoyISO()); cargar(); } }),
      el("span", { id: "horarios-acciones" })
    ),
    el("div", { class: "h-info", id: "horarios-info" }),
    el("div", { class: "h-msg", id: "horarios-msg" }),
    el("div", { id: "horarios-panel" }),
    el("div", { id: "horarios-contenido" }),
    el("div", { class: "h-leyenda" },
      el("span", { class: "c h-p", text: "● trabaja" }),
      el("span", { class: "c h-ft", text: "FT franco trabajado" }),
      el("span", { class: "c h-f", text: "F / FD franco" }),
      el("span", { class: "c h-nov", text: "V E ILT S novedad" }),
      el("span", { class: "c h-no", text: "· no trabaja en ese turno" }),
      el("span", { text: "Opaco = día no cargado a mano, sale del horario base." })
    )
  );
}

function ir(dias) { semanaActual = sumarDias(semanaActual, dias); cargar(); }

// ── Mozos de la app ─────────────────────────────────────────────────────────────────────
async function releerMozos() {
  const snap = await getDocsFromServer(collection(firestore(), "mozos"));
  mozosApp = snap.docs.map(d => ({ id: d.id, nombre: d.data().nombre || "", empleadoId: d.data().empleadoId ?? null }));
}

// Si no se pueden leer los mozos, la tabla se muestra igual, sin información de vínculo
async function asegurarMozosApp() {
  if (mozosApp) return;
  try { await releerMozos(); }
  catch (e) { console.warn("Horarios: no se pudieron leer los mozos de la app", e); mozosApp = null; }
}

// ── Escritura del vínculo (única escritura de esta pestaña) ─────────────────────────────
function conTimeout(promesa) {
  return Promise.race([promesa, new Promise((_, rej) =>
    setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "timeout" })), TIEMPO_ESCRITURA_MS))]);
}
function aviso(motivo) { return Object.assign(new Error(motivo), { code: "aviso" }); }

function manejarError(e) {
  console.warn("Horarios:", e);
  if (e && e.code === "aviso") setMsg(e.message, "err");
  else if (e && e.code === "timeout")
    setMsg("No se pudo confirmar el guardado a tiempo. Verificá la conexión y volvé a abrir la pestaña para ver el estado real.", "err");
  else setMsg(mensajeError(e), "err");
}

async function vincularUno(idMozo, emp) {
  if (ocupado) return;
  ocupado = true; setMsg("Verificando…");
  try {
    await conTimeout(releerMozos());
    const r = verificarVincular(mozosApp, idMozo, emp);
    if (!r.ok) throw aviso(r.motivo);
    if (r.yaEstaba) { pintar(); setMsg("Ya estaba vinculado."); return; }
    if (!confirm(`¿Vincular el mozo "${r.mozo.nombre}" de la app con el empleado "${emp.nombre}" del sistema de asistencia?`)) { pintar(); setMsg(""); return; }
    setMsg("Guardando…");
    await conTimeout(updateDoc(doc(firestore(), "mozos", idMozo), { empleadoId: emp.empleadoId }));
    r.mozo.empleadoId = emp.empleadoId;
    pintar(); setMsg(`✓ "${r.mozo.nombre}" vinculado con "${emp.nombre}".`, "ok");
  } catch (e) { pintar(); manejarError(e); }
  finally { ocupado = false; }
}

async function desvincular(idMozo, emp) {
  if (ocupado) return;
  ocupado = true; setMsg("Verificando…");
  try {
    await conTimeout(releerMozos());
    const r = verificarDesvincular(mozosApp, idMozo, emp);
    if (!r.ok) throw aviso(r.motivo);
    if (!confirm(`¿Quitar el vínculo del mozo "${r.mozo.nombre}" con el empleado "${emp.nombre}"? El mozo seguirá existiendo; solo dejará de seguir el horario de asistencia.`)) { pintar(); setMsg(""); return; }
    setMsg("Guardando…");
    await conTimeout(updateDoc(doc(firestore(), "mozos", idMozo), { empleadoId: deleteField() }));
    r.mozo.empleadoId = null;
    pintar(); setMsg(`Se quitó el vínculo de "${r.mozo.nombre}".`, "ok");
  } catch (e) { pintar(); manejarError(e); }
  finally { ocupado = false; }
}

// Lista de sugerencias de la semana que se está viendo, sobre la lectura actual de mozos
function sugeridasActuales() {
  const vinc = calcularVinculos(docActual.mozos, mozosApp);
  const lista = [];
  docActual.mozos.forEach(e => {
    const v = vinc.get(e.empleadoId);
    if (v && v.estado === "sugerido") lista.push({ emp: { empleadoId: e.empleadoId, nombre: e.nombre }, idMozo: v.idMozo, nombreApp: v.nombreApp });
  });
  return lista;
}

async function prepararLote() {
  if (ocupado) return;
  ocupado = true; setMsg("Verificando…");
  try {
    await conTimeout(releerMozos());
    pintar();
    const lista = sugeridasActuales();
    if (!lista.length) { setMsg("No hay sugerencias para confirmar."); return; }
    const verif = verificarLote(lista, mozosApp);
    if (!verif.ok) throw aviso(verif.motivo);
    const panel = document.getElementById("horarios-panel");
    panel.replaceChildren(el("div", { class: "h-panel" },
      el("div", { text: `Se van a vincular ${lista.length} mozos de la app con su empleado de asistencia. Revisá la lista:` }),
      el("div", { class: "h-panel-lista" }, lista.map(it => el("div", { text: `${it.nombreApp}  →  ${it.emp.nombre}` }))),
      el("div", { class: "h-panel-acc" },
        el("button", { class: "btn btn-gold", text: `Vincular los ${lista.length}`, onclick: () => aplicarLote(lista) }),
        el("button", { class: "btn btn-ghost", text: "Cancelar", onclick: () => { panel.replaceChildren(); setMsg(""); } }))));
    setMsg("");
  } catch (e) { manejarError(e); }
  finally { ocupado = false; }
}

async function aplicarLote(lista) {
  if (ocupado) return;
  ocupado = true; setMsg("Verificando…");
  try {
    await conTimeout(releerMozos());   // otra lectura fresca: pudo cambiar mientras se miraba la lista
    const verif = verificarLote(lista, mozosApp);
    if (!verif.ok) throw aviso("Algo cambió mientras revisabas la lista. " + verif.motivo + " No se guardó nada.");
    setMsg("Guardando…");
    const lote = writeBatch(firestore());   // todo o nada
    lista.forEach(it => lote.update(doc(firestore(), "mozos", it.idMozo), { empleadoId: it.emp.empleadoId }));
    await conTimeout(lote.commit());
    lista.forEach(it => { const m = mozosApp.find(x => x.id === it.idMozo); if (m) m.empleadoId = it.emp.empleadoId; });
    document.getElementById("horarios-panel").replaceChildren();
    pintar(); setMsg(`✓ Se vincularon ${lista.length} mozos.`, "ok");
  } catch (e) { pintar(); manejarError(e); }
  finally { ocupado = false; }
}

// ── Dibujo ──────────────────────────────────────────────────────────────────────────────
// Línea chica bajo el nombre: a qué mozo de la app corresponde el empleado, con sus controles
function lineaVinculo(v, emp, libres) {
  if (!v) return null;
  const selector = rotulo => {
    const s = el("select", { class: "h-sel", title: "Elegir a mano el mozo de la app" },
      el("option", { value: "", text: rotulo }),
      libres.map(m => el("option", { value: m.id, text: m.nombre })));
    s.addEventListener("change", () => { const id = s.value; s.value = ""; if (id) vincularUno(id, emp); });
    return s;
  };
  if (v.estado === "vinculado")
    return el("div", { class: "h-vinc h-vinc-ok" }, el("span", { text: "✓ " + v.nombreApp }),
      el("button", { class: "h-btn", text: "Desvincular", onclick: () => desvincular(v.idMozo, emp) }));
  if (v.estado === "sugerido")
    return el("div", { class: "h-vinc h-vinc-sug" }, el("span", { text: "≈ " + v.nombreApp + " (sugerido)" }),
      el("button", { class: "h-btn", text: "Confirmar", onclick: () => vincularUno(v.idMozo, emp) }),
      selector("Otro…"));
  if (v.estado === "ambiguo")
    return el("div", { class: "h-vinc h-vinc-amb" }, el("span", { text: "? varios candidatos: " + v.nombreApp }), selector("Elegir mozo…"));
  return el("div", { class: "h-vinc h-vinc-no" }, el("span", { text: "sin vincular" }), selector("Elegir mozo…"));
}

function dibujarTabla(docSemana, lunes, vinculos) {
  const dias = diasDeSemana(lunes);
  const hoy = hoyISO();
  const libres = mozosApp
    ? mozosApp.filter(m => m.empleadoId == null && normalizar(m.nombre).length > 0).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"))
    : [];
  const cab1 = el("tr", {}, el("th", { class: "h-nombre", rowspan: "2", text: "Mozo" }));
  const cab2 = el("tr", {});
  dias.forEach(f => {
    cab1.append(el("th", { colspan: "2", class: f === hoy ? "h-hoy" : "", text: `${nombreDia(f)} ${fechaCorta(f)}` }));
    cab2.append(el("th", { text: "TM" }), el("th", { text: "TN" }));
  });
  const cuerpo = el("tbody", {});
  docSemana.mozos.forEach(m => {
    const tr = el("tr", {}, el("td", { class: "h-nombre" },
      el("div", { text: m.nombre }),
      lineaVinculo(vinculos && vinculos.get(m.empleadoId), { empleadoId: m.empleadoId, nombre: m.nombre }, libres)));
    dias.forEach(f => {
      const d = (m.dias && m.dias[f]) || {};
      ["TM", "TN"].forEach(t => {
        const p = presentarEstado(d[t]);
        tr.append(el("td", {
          class: p.clase + (d.auto ? " h-auto" : "") + (f === hoy ? " h-hoy" : ""),
          title: p.ayuda + (d.auto ? " (horario base, no cargado a mano)" : ""),
          text: p.txt
        }));
      });
    });
    cuerpo.append(tr);
  });
  const pie = el("tr", {}, el("td", { class: "h-nombre", text: "Trabajan" }));
  dias.forEach(f => {
    const t = totalesDia(docSemana, f);
    pie.append(el("td", { text: String(t.TM) }), el("td", { text: String(t.TN) }));
  });
  return el("div", { class: "h-scroll" }, el("table", {}, el("thead", {}, cab1, cab2), cuerpo, el("tfoot", {}, pie)));
}

// Redibuja la semana actual con los datos que ya están en memoria (no lee nada de la red)
function pintar() {
  const info = document.getElementById("horarios-info");
  const acciones = document.getElementById("horarios-acciones");
  if (!info || !acciones) return;
  acciones.replaceChildren();
  info.className = "h-info";
  let texto = "";
  if (docActual) {
    const d = docActual;
    const vinc = mozosApp ? calcularVinculos(d.mozos, mozosApp) : null;
    const contenido = [dibujarTabla(d, semanaActual, vinc)];
    const estadoSem = d.estadoSemana === "confirmado" ? "confirmada" : d.estadoSemana === "borrador" ? "en borrador" : "sin cargar (horario base)";
    texto = `Semana ${estadoSem} · ${d.mozos.length} mozos`;
    if (vinc) {
      const sinEmp = mozosSinEmpleado(mozosApp, vinc);
      if (sinEmp.length) contenido.push(el("div", { class: "h-info", text: "Mozos de la app sin empleado asociado: " + sinEmp.map(m => `"${m.nombre}"`).join(", ") }));
      const r = resumenVinculos(vinc);
      texto += ` · Vinculados ${r.vinculado}, sugeridos ${r.sugerido}, sin vincular ${r.sin}` + (r.ambiguo ? `, ambiguos ${r.ambiguo}` : "");
      if (r.sugerido > 0)
        acciones.append(el("button", { class: "btn btn-gold", text: `Confirmar las ${r.sugerido} sugeridas`, onclick: prepararLote }));
    }
    document.getElementById("horarios-contenido").replaceChildren(...contenido);
  }
  texto += (texto ? " · " : "") + `Puente: ${infoPuente.texto}`;
  if (infoPuente.viejo) { info.classList.add("h-alerta"); texto += " (sin novedades del puente hace un rato)"; }
  info.textContent = texto;
}

async function cargar() {
  const miPedido = ++pedido;
  document.getElementById("horarios-rango").textContent = rangoSemana(semanaActual);
  document.getElementById("horarios-panel").replaceChildren();
  setMsg("");
  const info = document.getElementById("horarios-info");
  info.className = "h-info"; info.textContent = "";
  document.getElementById("horarios-acciones").replaceChildren();
  docActual = null;
  mostrarAviso("Cargando horarios…", false);
  try {
    const [snapSemana, snapEstado] = await Promise.all([
      getDoc(doc(firestore(), COLECCION, "semana_" + semanaActual)),
      getDoc(doc(firestore(), COLECCION, "_estado")).catch(() => null)
    ]);
    if (miPedido !== pedido) return; // se navegó a otra semana mientras cargaba
    // Frescura del puente: se mide por su última corrida, no por la última modificación del horario
    const est = snapEstado && snapEstado.exists() ? snapEstado.data() : null;
    const ult = est && est.ultimaCorrida && est.ultimaCorrida.toMillis ? est.ultimaCorrida.toMillis() : null;
    infoPuente = frescura(ult);
    if (!snapSemana.exists()) {
      mostrarAviso("No hay horarios publicados para esta semana.", false);
      pintar();
      return;
    }
    const d = snapSemana.data();
    if (!validarDoc(d)) { mostrarAviso("Los datos de esta semana no tienen el formato esperado.", true); return; }
    await asegurarMozosApp();
    if (miPedido !== pedido) return;
    docActual = d;
    pintar();
  } catch (e) {
    if (miPedido !== pedido) return;
    console.warn("Horarios:", e);
    mostrarAviso(mensajeError(e), true);
  }
}

// Se llama al abrir la pestaña. Todo va protegido: un error acá nunca debe afectar al resto de la app.
window.cargarHorarios = function () {
  try {
    if (!iniciado) {
      inyectarEstilos();
      armarBarra();
      semanaActual = lunesDe(hoyISO());
      iniciado = true;
    }
    mozosApp = null;   // releer los mozos cada vez que se abre la pestaña
    cargar();
  } catch (e) {
    console.warn("Horarios:", e);
    const raiz = document.getElementById("horarios-root");
    if (raiz) raiz.textContent = "No se pudo abrir la pestaña de horarios.";
  }
};
