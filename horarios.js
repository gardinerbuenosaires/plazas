// Pestaña "Horarios": muestra, SOLO LECTURA, los horarios de mozos publicados por el puente
// desde el sistema de asistencia (colección horarios_asistencia).
//
// Garantías:
//  - No lee nada al iniciar la app: recién consulta cuando se abre la pestaña.
//  - No escribe nunca en Firestore.
//  - Cualquier fallo se muestra dentro de la pestaña; el resto de la app no se entera.
//  - Es un archivo aparte: si fallara, rotaplaza.js sigue funcionando igual.
import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getFirestore, doc, getDoc, collection, getDocsFromServer } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { firebaseConfig } from "./config.js";
import {
  lunesDe, sumarDias, diasDeSemana, hoyISO, nombreDia, fechaCorta, rangoSemana,
  presentarEstado, totalesDia, validarDoc, frescura, mensajeError,
  calcularVinculos, resumenVinculos, mozosSinEmpleado
} from "./horarios-logica.js";

const COLECCION = "horarios_asistencia";
let db = null;
let semanaActual = null;   // lunes (ISO) de la semana que se está viendo
let pedido = 0;            // para descartar respuestas viejas si se navega rápido
let iniciado = false;
let mozosApp = null;       // mozos de la app (solo lectura), para mostrar el vínculo con asistencia
let mozosAppIntentado = false;

// Lee los mozos de la app UNA vez por apertura de la pestaña (unos 40 documentos). Si falla,
// la tabla se muestra igual, solo que sin la información de vínculo.
async function asegurarMozosApp() {
  if (mozosApp || mozosAppIntentado) return;
  mozosAppIntentado = true;
  try {
    const snap = await getDocsFromServer(collection(firestore(), "mozos"));
    mozosApp = snap.docs.map(d => ({ id: d.id, nombre: d.data().nombre || "", empleadoId: d.data().empleadoId ?? null }));
  } catch (e) {
    console.warn("Horarios: no se pudieron leer los mozos de la app", e);
    mozosApp = null;
  }
}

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
  #horarios-root .h-scroll{overflow-x:auto;border:1px solid var(--border);border-radius:8px}
  #horarios-root table{border-collapse:collapse;font-size:11px;width:100%}
  #horarios-root th,#horarios-root td{border:1px solid var(--border);padding:3px 4px;text-align:center;white-space:nowrap}
  #horarios-root thead th{background:var(--bg3);color:var(--text2);position:sticky;top:0}
  #horarios-root td.h-nombre,#horarios-root th.h-nombre{text-align:left;position:sticky;left:0;background:var(--bg2);z-index:1;min-width:170px;color:var(--text)}
  #horarios-root .h-hoy{box-shadow:inset 0 0 0 1px var(--gold)}
  #horarios-root .h-p{background:rgba(74,143,58,.28);color:var(--green2)}
  #horarios-root .h-ft{background:rgba(201,147,58,.3);color:var(--gold2);font-weight:700}
  #horarios-root .h-no{color:var(--text3)}
  #horarios-root .h-f{background:rgba(143,58,58,.35);color:#e09090;font-weight:700}
  #horarios-root .h-nov{background:rgba(176,90,16,.35);color:#e8903a;font-weight:700}
  #horarios-root .h-otro{background:var(--bg3);color:var(--text2)}
  #horarios-root .h-auto{opacity:.65}
  #horarios-root .h-vinc{font-size:9px;font-weight:400;line-height:1.3;margin-top:1px}
  #horarios-root .h-vinc-ok{color:var(--green2)}
  #horarios-root .h-vinc-sug{color:var(--gold2)}
  #horarios-root .h-vinc-amb{color:#e8903a}
  #horarios-root .h-vinc-no{color:var(--text3)}
  #horarios-root tfoot td{background:var(--bg3);color:var(--text2);font-weight:600}
  #horarios-root .h-leyenda{display:flex;gap:10px;flex-wrap:wrap;font-size:10px;color:var(--text3);margin-top:8px}
  #horarios-root .h-leyenda span.c{padding:1px 6px;border-radius:4px}`;
  document.head.append(el("style", { id: "horarios-estilos", text: css }));
}

function mostrarAviso(texto, esError) {
  const cont = document.getElementById("horarios-contenido");
  cont.replaceChildren(el("div", { class: "h-aviso" + (esError ? " h-err" : ""), text: texto }));
}

function armarBarra() {
  const raiz = document.getElementById("horarios-root");
  raiz.replaceChildren(
    el("div", { class: "h-barra" },
      el("button", { class: "btn btn-ghost", text: "◀", onclick: () => ir(-7) }),
      el("span", { class: "h-rango", id: "horarios-rango" }),
      el("button", { class: "btn btn-ghost", text: "▶", onclick: () => ir(7) }),
      el("button", { class: "btn btn-ghost", text: "Hoy", onclick: () => { semanaActual = lunesDe(hoyISO()); cargar(); } })
    ),
    el("div", { class: "h-info", id: "horarios-info" }),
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

// Línea chica bajo el nombre: a qué mozo de la app corresponde el empleado de asistencia
function lineaVinculo(v) {
  if (!v) return null;
  if (v.estado === "vinculado") return el("div", { class: "h-vinc h-vinc-ok", text: "✓ " + v.nombreApp });
  if (v.estado === "sugerido") return el("div", { class: "h-vinc h-vinc-sug", title: "Sugerencia: todavía no está vinculado", text: "≈ " + v.nombreApp + " (sugerido)" });
  if (v.estado === "ambiguo") return el("div", { class: "h-vinc h-vinc-amb", text: "? varios candidatos: " + v.nombreApp });
  return el("div", { class: "h-vinc h-vinc-no", text: "sin vincular" });
}

function dibujarTabla(docSemana, lunes, vinculos) {
  const dias = diasDeSemana(lunes);
  const hoy = hoyISO();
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
      lineaVinculo(vinculos && vinculos.get(m.empleadoId))));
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

async function cargar() {
  const miPedido = ++pedido;
  document.getElementById("horarios-rango").textContent = rangoSemana(semanaActual);
  const info = document.getElementById("horarios-info");
  info.className = "h-info"; info.textContent = "";
  mostrarAviso("Cargando horarios…", false);
  try {
    const [snapSemana, snapEstado] = await Promise.all([
      getDoc(doc(firestore(), COLECCION, "semana_" + semanaActual)),
      getDoc(doc(firestore(), COLECCION, "_estado")).catch(() => null)
    ]);
    if (miPedido !== pedido) return; // se navegó a otra semana mientras cargaba
    if (!snapSemana.exists()) {
      mostrarAviso("No hay horarios publicados para esta semana.", false);
    } else {
      const d = snapSemana.data();
      if (!validarDoc(d)) { mostrarAviso("Los datos de esta semana no tienen el formato esperado.", true); return; }
      await asegurarMozosApp();
      if (miPedido !== pedido) return;
      const vinc = mozosApp ? calcularVinculos(d.mozos, mozosApp) : null;
      const contenido = [dibujarTabla(d, semanaActual, vinc)];
      if (vinc) {
        const sinEmp = mozosSinEmpleado(mozosApp, vinc);
        if (sinEmp.length) contenido.push(el("div", { class: "h-info", text: "Mozos de la app sin empleado asociado: " + sinEmp.map(m => `"${m.nombre}"`).join(", ") }));
      }
      document.getElementById("horarios-contenido").replaceChildren(...contenido);
      const estadoSem = d.estadoSemana === "confirmado" ? "confirmada" : d.estadoSemana === "borrador" ? "en borrador" : "sin cargar (horario base)";
      info.textContent = `Semana ${estadoSem} · ${d.mozos.length} mozos`;
      if (vinc) {
        const r = resumenVinculos(vinc);
        info.textContent += ` · Vinculados ${r.vinculado}, sugeridos ${r.sugerido}, sin vincular ${r.sin}` + (r.ambiguo ? `, ambiguos ${r.ambiguo}` : "");
      }
    }
    // Frescura del puente: se mide por su última corrida, no por la última modificación del horario
    const est = snapEstado && snapEstado.exists() ? snapEstado.data() : null;
    const ult = est && est.ultimaCorrida && est.ultimaCorrida.toMillis ? est.ultimaCorrida.toMillis() : null;
    const fr = frescura(ult);
    info.textContent += (info.textContent ? " · " : "") + `Puente: ${fr.texto}`;
    if (fr.viejo) { info.classList.add("h-alerta"); info.textContent += " (sin novedades del puente hace un rato)"; }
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
    mozosApp = null; mozosAppIntentado = false;   // releer los mozos cada vez que se abre la pestaña
    cargar();
  } catch (e) {
    console.warn("Horarios:", e);
    const raiz = document.getElementById("horarios-root");
    if (raiz) raiz.textContent = "No se pudo abrir la pestaña de horarios.";
  }
};
