{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cache = {};
async function getJSON(url) {
  if (!(url in cache)) cache[url] = fetch(url + '?v=' + Math.floor(Date.now() / 600000)).then(r => r.ok ? r.json() : null).catch(() => null);
  return cache[url];
}
const hoyLima = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
const sumarDia = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const fmtDia = d => { const [y, m, dd] = d.split('-'); return `${dd}/${m}`; };

// ---------- SENAMHI en vivo, desde el navegador de quien mira ----------
// El gráfico público de cada estación permite lectura desde otras páginas (CORS).
// Desde una conexión en el Perú responde; desde servidores fuera del país, no.
const vivo = {};          // dia -> cod -> {pp:[144], t:[144]}
const vivoZona = {};      // zona -> promesa con {ok, n, hora}
const GRAF = 'https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/map_red_graf.php?estado=AUTOMATICA&tipo_esta=M&cod_old=';
function serieGraf(html, etiqueta) {
  const i = html.indexOf("name: '" + etiqueta);
  if (i < 0) return [];
  const m = html.slice(i).match(/data\s*:\s*\[([^\]]*)\]/);
  return m ? m[1].split(',').map(x => x.trim()).filter((x, k, a) => x !== '' || k < a.length - 1).map(x => (x === 'null' || x === '') ? null : +x) : [];
}
function parseGraf(html) {
  const m = html.match(/categories\s*:\s*\[([^\]]*)\]/);
  if (!m) return {};
  const cats = m[1].split(',').map(c => c.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  const pp = serieGraf(html, 'Precipitaci'), t = serieGraf(html, 'Temperatura');
  const hoy = hoyLima(), anioHoy = +hoy.slice(0, 4), mesHoy = +hoy.slice(5, 7);
  const out = {};
  cats.forEach((c, k) => {
    const x = c.match(/(\d{2})\/(\d{2}) (\d{2}):(\d{2})/); if (!x) return;
    const [d, mes, h, mi] = x.slice(1).map(Number); if (mi % 10) return;
    const dia = `${mes > mesHoy ? anioHoy - 1 : anioHoy}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const r = out[dia] ||= { pp: Array(144).fill(null), t: Array(144).fill(null) };
    const s = h * 6 + mi / 10;
    if (pp[k] != null) r.pp[s] = pp[k];
    if (t[k] != null) r.t[s] = t[k];
  });
  return out;
}
function fus(a, b) {
  const o = { pp: (a?.pp || Array(144).fill(null)).slice(), t: (a?.t || Array(144).fill(null)).slice() };
  for (const v of ['pp', 't']) (b?.[v] || []).forEach((x, i) => { if (x != null) o[v][i] = x; });
  return o;
}
function cargarVivo(zona) {
  if (vivoZona[zona]) return vivoZona[zona];
  const lista = estaciones.filter(s => s.zona === zona);
  let ok = 0, i = 0;
  const una = async s => {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(`${GRAF}&cod=${encodeURIComponent(s.cod)}&cate=${encodeURIComponent(s.cate)}`, { signal: ctl.signal });
      if (!r.ok) return;
      const por = parseGraf(await r.text());
      for (const [dia, reg] of Object.entries(por)) { (vivo[dia] ||= {})[s.cod] = reg; }
      ok++;
    } catch (e) { /* sin respuesta */ } finally { clearTimeout(to); }
  };
  const trabajador = async () => { while (i < lista.length) await una(lista[i++]); };
  vivoZona[zona] = Promise.all(Array.from({ length: 6 }, trabajador)).then(() => ({ ok, n: lista.length, hora: new Date(Date.now() - 5 * 3600e3).toISOString().slice(11, 16) }));
  return vivoZona[zona];
}
async function emaDia(dia) {
  const base = await getJSON(`data/ema/${dia}.json`) || {};
  const v = vivo[dia]; if (!v) return base;
  const out = { ...base };
  for (const [cod, r] of Object.entries(v)) out[cod] = fus(base[cod], r);
  return out;
}

let estado = null, estaciones = [], cuencas = {}, conv = {};

// ---------- lluvia y temperatura por hora ----------
function horaria(reg, regSig, v) {
  // 24 valores: lluvia de h a h+1 (suma de h:10 ... h+1:00) o temperatura a las h:00
  const a = reg?.[v] || [], b = regSig?.[v] || [];
  const out = [];
  for (let h = 0; h < 24; h++) {
    if (v === 't') { out.push(a[h * 6] ?? null); continue; }
    let s = 0, n = 0;
    for (let k = 1; k <= 6; k++) {
      const i = h * 6 + k, x = i < 144 ? a[i] : b[0];
      if (x != null) { s += x; n++; }
    }
    out.push(n ? Math.round(s * 10) / 10 : null);
  }
  return out;
}
// ---------- día de lluvia: de 07 h del día anterior a 07 h del día D ----------
// Regla del tablero (decidida 2027-01-01): el día D es la lluvia de 07:00 de D-1 a 07:00 de D, fechada
// por el día de lectura, como los boletines del SENAMHI. SENAMHI etiqueta cada valor con la hora en que
// termina su intervalo: «07:00» es lo caído de 06:50 a 07:00 (o de 06 a 07 h en las horarias). El día D
// suma entonces de las 07:10 (o 08:00) de D-1 a las 07:00 de D.
// La base de datos del SENAMHI fecha la convencional por el día de inicio: su valor del día X es nuestro X+1.
// Último día de lluvia cerrado: hoy, si ya pasaron las 07 h (con margen a las 08 h); si no, ayer.
const ultimoDiaCerrado = () => ahoraLima().getUTCHours() >= 8 ? hoyLima() : sumarDia(hoyLima(), -1);
const convLect = (c, d) => c.pp?.[sumarDia(d, -1)];
// 24 valores horarios del día de lluvia D: columna k = hora de (7+k) a (8+k), empezando en D-1.
function horas0707(regAnt, reg) {
  const s = [...(regAnt?.pp || Array(144).fill(null)), ...(reg?.pp || Array(144).fill(null))];
  return Array.from({ length: 24 }, (_, k) => {
    let x = 0, n = 0;
    for (let j = 1; j <= 6; j++) { const v = s[(7 + k) * 6 + j]; if (v != null) { x += v; n++; } }
    return n ? Math.round(x * 10) / 10 : null;
  });
}
// Total del día de lluvia D, con cuántas de las 24 horas tienen dato. Si falta una sola, queda incompleto.
function dia0707(regAnt, reg) {
  const h = horas0707(regAnt, reg), n = h.filter(x => x != null).length;
  if (!n) return null;
  return { mm: Math.round(h.reduce((a, b) => a + (b || 0), 0) * 10) / 10, horas: n, completo: n === 24 };
}
// Fin de la hora k del día de lluvia D (k = 0 es de 07 a 08 h de D-1), en segundos Unix.
const finHora = (d, k) => Date.parse(`${sumarDia(d, -1)}T08:00:00-05:00`) / 1000 + 3600 * k;
function maxVal(v) { let m = null, i = -1; v.forEach((x, k) => { if (x != null && (m == null || x > m)) { m = x; i = k; } }); return m == null ? null : { mm: m, i }; }
const etiqHora0707 = k => `${(7 + k) % 24}-${(8 + k) % 24}`;
const rangoDia = d => `07 h del ${fmtDia(sumarDia(d, -1))} a 07 h del ${fmtDia(d)}`;
// El valor convencional del día D (hoy) llega con la lectura de las 07 h; si el último guardado es anterior, es provisional.
const convProvisional = d => !estado?.ultima_senamhi || estado.ultima_senamhi < `${d} 08:00`;
const mmInc = x => x == null ? '' : x.mm + (x.completo ? '' : '*');
// Escalas de lluvia: una para la hora (mm/h) y otra para el día (mm). Misma paleta, ordenada de claro a oscuro
// (luminosidad OKLab 0.93 → 0.30, verificada); texto blanco desde el quinto color.
const PAL = ['#dbe9f6', '#b3d3ea', '#7fb5dc', '#4a90c8', '#2166ac', '#0b4a8f', '#1d2f7a', '#3b0f6b'];
const CORTES_H = [1, 2, 5, 10, 20, 30, 50], CORTES_D = [1, 5, 10, 20, 50, 100, 150];
function escala(x, cortes) {
  if (x == null || x === 0) return '';
  let i = cortes.findIndex(c => x < c); if (i < 0) i = PAL.length - 1;
  return `background:${PAL[i]};color:${i >= 4 ? '#fff' : '#16202a'}`;
}
// Intensidad (criterio del tablero, 2027-01-01): una hora de 25 mm suele tener un pico de 10 min cercano a 50 mm/h,
// donde los pluviómetros de balancín empiezan a subestimar; una de 50 mm, cercano a 100 mm/h, donde la OMM-8
// (sección 6.5.2.2) llama apreciable la pérdida y la intercomparación de campo de la OMM (IOM-99) midió −10 a −15 %.
const INT1 = 25, INT2 = 50;
const nivelInt = x => x == null ? 0 : x >= INT2 ? 2 : x >= INT1 ? 1 : 0;
const intCls = x => ['', ' int1', ' int2'][nivelInt(x)];
const intTxt = x => ['', 'Intensidad alta: el pluviómetro puede quedar unos pocos % bajo', 'Cerca del límite del sensor: el valor puede quedar 5 a 15 % bajo'][nivelInt(x)];
const colorLluvia = x => escala(x, CORTES_D);
const colorLluviaH = x => escala(x, CORTES_H);
function leyenda(tipo) {
  const c = tipo === 'h' ? CORTES_H : CORTES_D;
  const et = [`<${c[0]}`, ...c.slice(0, -1).map((v, i) => `${v}-${c[i + 1]}`), `≥${c[c.length - 1]}`];
  return `<div class="leyenda"><span class="sin">${tipo === 'h' ? 'mm en la hora' : 'mm en el día'}</span>${et.map((e, i) => `<i style="background:${PAL[i]};color:${i >= 4 ? '#fff' : '#16202a'}">${e}</i>`).join('')}<i class="cero"></i><span class="sin">0</span><i class="nd"></i><span class="sin">sin dato</span>${tipo === 'h' ? `<i class="int1"></i><span class="sin">${INT1} mm o más: intensidad alta</span><i class="int2"></i><span class="sin">${INT2} mm o más: cerca del límite del sensor</span>` : ''}</div>`;
}
const kpi = (et, val, pie, estilo = '', cls = '') => `<div class="kpi ${cls}"><span class="k-et">${et}</span><b class="k-val" style="${estilo}">${val}</b>${pie ? `<span class="k-pie">${pie}</span>` : ''}</div>`;
function ponerLeyenda() {
  const f = subEma === 'est' ? frecEst : subEma;
  $('ema-ley').innerHTML = varEma !== 'pp' || subEma === 'conv' ? '' : leyenda(f === 'horas' || f === 'hora' ? 'h' : 'd');
}
// Tablas que crecen a la derecha: mostrar el día más reciente (último a la derecha).
const alFinal = sel => document.querySelectorAll(sel).forEach(e => { e.scrollLeft = e.scrollWidth; });
function colorTemp(x) {
  if (x == null) return '';
  const t = Math.max(0, Math.min(1, (x - 14) / 20));
  const r = Math.round(255 * Math.min(1, 0.2 + t * 1.2)), g = Math.round(255 * (1 - Math.abs(t - 0.45) * 1.3)), b = Math.round(255 * Math.max(0, 1 - t * 1.6));
  return `background:rgb(${r},${Math.max(60, g)},${b});color:${t > 0.75 ? '#fff' : '#16202a'}`;
}

let ultFilas = null, mapa = null, capaMapa = null;
let zonaActual = 'lima', varEma = 'pp', vistaEma = 'auto', subEma = 'horas', wpcIngles = false;
const TRAMO = { baja: 'B', media: 'M', alta: 'A' };
const cu = s => cuencas[s.cod] || { cuenca: 'Sin cuenca asignada', orden: 99, alt: null, tramo: null };
const porCuenca = (a, b) => (cu(a.s).orden - cu(b.s).orden) || ((cu(b.s).alt ?? -1) - (cu(a.s).alt ?? -1));
function conGrupos(filas, fila, ncol) {
  let ult = null, html = '';
  for (const f of filas) {
    const c = cu(f.s);
    if (c.cuenca !== ult) { html += `<tr class="grupo"><td class="name">${c.cuenca.startsWith("Intercuenca") ? "" : "Cuenca "}${esc(c.cuenca)}</td><td colspan="${ncol}"></td></tr>`; ult = c.cuenca; }
    html += fila(f);
  }
  return html;
}
const etiq = s => { const c = cu(s); return `${esc(s.nom)} <span class="alt" title="Parte ${c.tramo || 'sin dato'} de la cuenca">${c.alt == null ? 's/d' : c.alt + ' m'} · ${c.tramo ? TRAMO[c.tramo] : '?'}${(s.cate || '').startsWith('EH') ? ' · H' : ''}</span>`; };
async function verEma(zona) {
  zonaActual = zona;
  const dia = $('dia').value || hoyLima();
  const [regAnt, reg, regSig] = await Promise.all([emaDia(sumarDia(dia, -1)), emaDia(dia), emaDia(sumarDia(dia, 1))]);
  const lista = estaciones.filter(s => s.zona === zona);
  const pp = varEma === 'pp';
  const filas = lista.map(s => {
    const h = pp ? horas0707(regAnt?.[s.cod], reg?.[s.cod]) : horaria(reg?.[s.cod], regSig?.[s.cod], 't');
    const vals = h.filter(x => x != null);
    const tot = pp ? (vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) * 10) / 10 : null) : (vals.length ? Math.max(...vals) : null);
    return { s, h, tot, n: vals.length, completo: vals.length === 24, mh: pp ? maxVal(h) : null };
  });
  const conDato = filas.filter(f => f.n), sinDato = filas.filter(f => !f.n);
  const zonaTxt = zona === 'lima' ? 'Lima' : 'la costa norte (Tumbes, Piura, Lambayeque)';
  let ultima = -1; for (const f of conDato) f.h.forEach((x, i) => { if (x != null) ultima = Math.max(ultima, i); });
  const zonaCorta = zona === 'lima' ? 'Lima' : 'Costa norte';
  if (!conDato.length) {
    $('ema-titulo').textContent = `${zonaCorta} · ${fmtDia(dia)}: todavía no hay horas con dato`;
    $('ema-kpis').innerHTML = '';
  } else if (pp) {
    conDato.sort((a, b) => (b.tot ?? 0) - (a.tot ?? 0));
    const llov = conDato.filter(f => f.tot > 0), max = conDato[0];
    const int = [...conDato].sort((a, b) => (b.mh?.mm ?? -1) - (a.mh?.mm ?? -1))[0];
    const ninc = conDato.filter(f => !f.completo).length;
    $('ema-titulo').innerHTML = `${zonaCorta} · lluvia del ${fmtDia(dia)} <span class="sin">${rangoDia(dia)}</span>`;
    $('ema-kpis').innerHTML = [
      kpi('Llovió en', `${llov.length} de ${conDato.length}`, 'estaciones con dato'),
      kpi('Mayor total', max.tot > 0 ? `${max.tot} mm${max.completo ? '' : '*'}` : '0 mm', max.tot > 0 ? esc(max.s.nom) : 'ninguna estación registró lluvia', colorLluvia(max.tot)),
      kpi('Hora más lluviosa', int?.mh?.mm > 0 ? `${int.mh.mm} mm/h` : '0 mm/h', int?.mh?.mm > 0 ? `${esc(int.s.nom)}, de ${etiqHora0707(int.mh.i).replace('-', ' a ')} h${nivelInt(int.mh.mm) ? `. ${intTxt(int.mh.mm)}` : ''}` : '', colorLluviaH(int?.mh?.mm), nivelInt(int?.mh?.mm) ? 'aten' : ''),
      kpi('Incompletas (*)', `${ninc}`, ninc ? 'con horas sin dato' : 'todas con las 24 horas', '', ninc ? 'aten' : ''),
    ].join('');
  } else {
    conDato.sort((a, b) => (b.tot ?? -99) - (a.tot ?? -99));
    const mins = conDato.map(f => ({ f, m: Math.min(...f.h.filter(x => x != null)) })).sort((a, b) => a.m - b.m);
    $('ema-titulo').innerHTML = `${zonaCorta} · temperatura del ${fmtDia(dia)} <span class="sin">de 0 a 24 h</span>`;
    $('ema-kpis').innerHTML = [
      kpi('Máxima', `${conDato[0].tot} °C`, esc(conDato[0].s.nom), colorTemp(conDato[0].tot)),
      kpi('Mínima', `${mins[0].m} °C`, esc(mins[0].f.s.nom), colorTemp(mins[0].m)),
      kpi('Con dato', `${conDato.length} de ${filas.length}`, 'estaciones'),
    ].join('');
  }
  ponerLeyenda();
  const vz = vivoZona[zona] ? await Promise.race([vivoZona[zona], Promise.resolve(null)]) : null;
  const vtxt = vz ? (vz.ok ? `En vivo desde SENAMHI a las ${vz.hora}: ${vz.ok} de ${vz.n} estaciones respondieron.` : 'SENAMHI no respondió desde esta conexión (solo responde desde el Perú); se muestra lo último guardado.') : 'Consultando SENAMHI en vivo…';
  $('ema-nota').textContent = (ultima >= 0 ? (pp ? `Datos hasta las ${(8 + ultima) % 24}:00 del ${fmtDia(ultima < 17 ? sumarDia(dia, -1) : dia)} (hora de Lima). ` : `Datos hasta la hora ${ultima + 1}:00 del ${fmtDia(dia)} (hora de Lima). `) : '') + vtxt;
  if (!vivoZona[zona]) cargarVivo(zona).then(() => { if (zonaActual === zona && !$('v-ema').hidden) verEma(zona); });
  const head = `<tr><th class="name"></th><th class="tot">${pp ? 'Total' : 'Máx.'}</th>${pp ? '<th class="mh" title="Mayor lluvia en una hora dentro del día: intensidad en mm/h">mm/h</th>' : ''}${Array.from({ length: 24 }, (_, h) => `<th class="${pp && h === 17 ? 'corte' : ''}">${pp ? etiqHora0707(h) : h + 'h'}</th>`).join('')}</tr>`;
  const col = pp ? colorLluviaH : colorTemp;
  conDato.sort(porCuenca);
  const celdaH = (x, i) => { const c = pp && i === 17 ? ' corte' : ''; return x == null ? `<td class="${i <= ultima ? 'nd' : ''}${c}"></td>` : pp && x === 0 ? `<td class="cero${c}"></td>` : `<td class="${c}${pp ? intCls(x) : ''}" style="${col(x)}"${pp && nivelInt(x) ? ` title="${intTxt(x)}"` : ''}>${x}</td>`; };
  const fila = f => `<tr><td class="name" data-cod="${esc(f.s.cod)}" title="Ver esta estación por hora y por día">${etiq(f.s)}</td><td class="tot" style="${pp ? colorLluvia(f.tot) : colorTemp(f.tot)}"${pp && !f.completo ? ` title="Incompleto: ${f.n} de 24 horas con dato"` : ''}>${f.tot == null ? '' : f.tot + (pp ? (f.completo ? '' : '*') : '°')}</td>${pp ? `<td class="mh${intCls(f.mh?.mm)}" style="${colorLluviaH(f.mh?.mm)}"${nivelInt(f.mh?.mm) ? ` title="${intTxt(f.mh.mm)}"` : ''}>${f.mh?.mm > 0 ? f.mh.mm : ''}</td>` : ''}${f.h.map(celdaH).join('')}</tr>`;
  $('matriz').innerHTML = head + conGrupos(conDato, fila, pp ? 26 : 25);
  // Si la matriz no entra a lo ancho, abrirla en la primera hora con lluvia.
  const wrap = $('matriz-wrap');
  if (pp && wrap.scrollWidth > wrap.clientWidth) {
    const k = Math.min(...conDato.map(f => f.h.findIndex(x => x > 0)).filter(k => k >= 0));
    const cab = $('matriz').rows[0].cells;
    if (isFinite(k) && cab[3 + k]) wrap.scrollLeft = Math.max(0, cab[3 + k].offsetLeft - cab[3].offsetLeft - 40);
  } else wrap.scrollLeft = 0;
  const enTarjetas = vistaEma === 'auto' ? esCelular() : vistaEma === 'tarjetas';
  $('matriz-wrap').hidden = enTarjetas; $('tarjetas-ema').hidden = !enTarjetas;
  $('vista-ema').textContent = enTarjetas ? 'Ver como matriz' : 'Ver como tarjetas';
  if (enTarjetas) $('tarjetas-ema').innerHTML = `<p class="sin">Barras: ${pp ? 'lluvia' : 'temperatura'} de cada hora, ${pp ? `de 07 h del ${fmtDia(sumarDia(dia, -1))} a 07 h del ${fmtDia(dia)}` : 'de 0 a 24 h'}. A la derecha, ${pp ? 'el total (con * si faltan horas). Toca una estación para verla hora por hora' : 'la máxima'}.</p>` + tarjetasEma(conDato, varEma, ultima);
  $('sinlluvia').innerHTML = sinDato.length ? `<p class="sin">Sin dato de ${varEma === 'pp' ? 'lluvia' : 'temperatura'} en el gráfico público ese día: ${sinDato.map(f => esc(f.s.nom)).join(', ')}.</p>` : '';
  ultFilas = { zona, dia, filas: conDato, sinDato };
  if (subEma === 'mapa') verMapa();
  if (subEma === 'est') await verEst(zona, dia);
  await verDias(zona, dia);
  await verConv(zona, dia);
}
// ---------- una estación, por hora y por día ----------
// El gráfico público y la API del SENAMHI entregan un valor por hora (el gráfico dice «cada 10 min», pero solo
// trae valores a la hora en punto; verificado 2027-01-01). Por eso la intensidad más fina disponible es mm/h.
let estSel = null, estElegida = false, frecEst = 'hora';
const tarjetaCifra = (tit, cifra, pie, estilo = '') => kpi(tit, cifra, pie, estilo);
async function verEst(zona, dia) {
  const lista = estaciones.filter(s => s.zona === zona).map(s => ({ s })).sort(porCuenca).map(x => x.s);
  if (!estElegida || !lista.some(s => s.cod === estSel)) {
    const top = [...(ultFilas?.zona === zona ? ultFilas.filas : [])].sort((a, b) => (b.tot ?? -99) - (a.tot ?? -99))[0];
    estSel = top?.s.cod || lista[0]?.cod;
  }
  $('est-sel').innerHTML = lista.map(s => `<option value="${esc(s.cod)}"${s.cod === estSel ? ' selected' : ''}>${esc(s.nom)}</option>`).join('');
  document.querySelectorAll('#est-frec button').forEach(b => b.classList.toggle('on', b.dataset.f === frecEst));
  const s = lista.find(x => x.cod === estSel); if (!s) return;
  const dias = Array.from({ length: 8 }, (_, i) => sumarDia(dia, i - 7));
  const regs = await Promise.all(dias.map(d => emaDia(d)));
  const rA = regs[6]?.[s.cod], r = regs[7]?.[s.cod];
  const cont = $('est-graf'); cont.innerHTML = '';
  for (let k = graficos.length - 1; k >= 0; k--) if (graficos[k][2] === cont) graficos.splice(k, 1);
  ponerLeyenda();
  const barras = typeof uPlot !== 'undefined' && uPlot.paths?.bars ? uPlot.paths.bars({ size: [0.85, 40] }) : undefined;
  if (varEma === 'pp') {
    const h = horas0707(rA, r), d = dia0707(rA, r), m = maxVal(h);
    const nll = h.filter(x => x > 0).length, nd = h.filter(x => x == null).length;
    $('est-res').innerHTML = [
      tarjetaCifra(`Lluvia del ${fmtDia(dia)}`, d ? `${d.mm} mm${d.completo ? '' : '*'}` : 'sin dato', `${rangoDia(dia)}${d && !d.completo ? `. Incompleto: ${d.horas} de 24 horas` : ''}`, colorLluvia(d?.mm)),
      tarjetaCifra('Hora más lluviosa', m && m.mm > 0 ? `${m.mm} mm/h` : '0 mm/h', m && m.mm > 0 ? `De ${etiqHora0707(m.i).replace('-', ' a ')} h del ${fmtDia(m.i < 17 ? sumarDia(dia, -1) : dia)}${nivelInt(m.mm) ? `. ${intTxt(m.mm)}` : ''}` : '', colorLluviaH(m?.mm)),
      tarjetaCifra('Horas con lluvia', `${nll} de 24`, nd ? `${nd} horas sin dato` : 'Todas las horas con dato'),
    ].join('');
    if (frecEst === 'hora') {
      let a = 0; const ac = h.map(x => (a += x || 0, Math.round(a * 10) / 10));
      const th = h.map((_, k) => finHora(dia, k));
      grafico(cont, `${s.nom}: lluvia por hora, ${rangoDia(dia)}`, [th, h], [{ label: 'mm en la hora', stroke: '#2166ac', fill: '#2166ac', paths: barras, points: { show: false } }], { height: 230 });
      grafico(cont, 'Acumulado del día (mm)', [th, ac], [{ label: 'Acumulado', stroke: '#16202a', points: { show: false } }], { height: 120 });
      a = 0;
      $('est-tabla').innerHTML = `<table class="tabla mini"><tr><th>Hora</th><th>mm</th><th>Acumulado</th><th>Intensidad</th></tr>${h.map((x, k) => `<tr><td>${etiqHora0707(k).replace('-', ' a ')} h del ${fmtDia(k < 17 ? sumarDia(dia, -1) : dia)}</td><td class="${intCls(x)}" style="${colorLluviaH(x)}"${nivelInt(x) ? ` title="${intTxt(x)}"` : ''}>${x ?? '<span class="sin">sin dato</span>'}</td><td>${Math.round((a += x || 0) * 10) / 10}</td><td class="sin">${['', 'alta', 'cerca del límite'][nivelInt(x)]}</td></tr>`).join('')}</table><p class="sin">Cada barra se dibuja en la hora en que termina: la de 20 a 21 h, a las 21 h.</p>`;
    } else {
      const d7 = dias.slice(1).map((dd, i) => ({ dd, x: dia0707(regs[i]?.[s.cod], regs[i + 1]?.[s.cod]), m: maxVal(horas0707(regs[i]?.[s.cod], regs[i + 1]?.[s.cod])) }));
      grafico(cont, `${s.nom}: lluvia por día (07 a 07 h), últimos 7 días`, [d7.map(o => Date.parse(`${o.dd}T07:00:00-05:00`) / 1000), d7.map(o => o.x?.mm ?? null)],
        [{ label: 'mm en el día', stroke: '#2166ac', fill: '#2166ac', paths: barras, points: { show: false } }], { height: 260 });
      $('est-tabla').innerHTML = `<table class="tabla mini"><tr><th>Día (fecha de lectura)</th><th>Periodo</th><th>mm</th><th>Hora más lluviosa</th></tr>${d7.map(o => `<tr><td>${fmtDia(o.dd)}</td><td>${rangoDia(o.dd)}</td><td${o.x ? ` style="${colorLluvia(o.x.mm)}"` : ''}>${o.x ? mmInc(o.x) : '<span class="sin">sin dato</span>'}</td><td>${o.m && o.m.mm > 0 ? `${o.m.mm} mm/h` : ''}</td></tr>`).join('')}</table><p class="sin">*: faltan horas; el total es parcial. El archivo del tablero empieza el 28/12/2026.</p>`;
    }
  } else {
    const h = horaria(r, null, 't'), ok = h.filter(x => x != null), t0 = Date.parse(`${dia}T00:00:00-05:00`) / 1000;
    const iMax = ok.length ? h.indexOf(Math.max(...ok)) : -1, iMin = ok.length ? h.indexOf(Math.min(...ok)) : -1;
    $('est-res').innerHTML = [
      tarjetaCifra(`Máxima del ${fmtDia(dia)}`, iMax < 0 ? 'sin dato' : `${h[iMax]} °C`, iMax < 0 ? '' : `a las ${iMax} h`),
      tarjetaCifra(`Mínima del ${fmtDia(dia)}`, iMin < 0 ? 'sin dato' : `${h[iMin]} °C`, iMin < 0 ? '' : `a las ${iMin} h`),
      tarjetaCifra('Horas con dato', `${ok.length} de 24`, 'de 00 a 23 h'),
    ].join('');
    if (frecEst === 'hora') {
      grafico(cont, `${s.nom}: temperatura por hora, ${fmtDia(dia)}`, [h.map((_, k) => t0 + 3600 * k), h], [{ label: '°C', stroke: '#c0392b' }]);
      $('est-tabla').innerHTML = `<table class="tabla mini"><tr>${h.map((_, k) => `<th>${k}h</th>`).join('')}</tr><tr>${h.map(x => `<td style="${colorTemp(x)}">${x ?? ''}</td>`).join('')}</tr></table>`;
    } else {
      const d7 = dias.slice(1).map((dd, i) => { const o = horaria(regs[i + 1]?.[s.cod], null, 't').filter(x => x != null); return { dd, mx: o.length ? Math.max(...o) : null, mn: o.length ? Math.min(...o) : null, n: o.length }; });
      grafico(cont, `${s.nom}: máxima y mínima por día (00 a 24 h), últimos 7 días`, [d7.map(o => Date.parse(`${o.dd}T12:00:00-05:00`) / 1000), d7.map(o => o.mx), d7.map(o => o.mn)], [{ label: 'Máxima', stroke: '#c0392b' }, { label: 'Mínima', stroke: '#1f6fb5' }]);
      $('est-tabla').innerHTML = `<table class="tabla mini"><tr><th>Día</th><th>Máxima</th><th>Mínima</th><th>Horas con dato</th></tr>${d7.map(o => `<tr><td>${fmtDia(o.dd)}</td><td>${o.mx ?? ''}</td><td>${o.mn ?? ''}</td><td>${o.n} de 24</td></tr>`).join('')}</table>`;
    }
  }
}
// Parte una lista larga de estaciones en dos columnas sin cortar una cuenca, si la pantalla da para eso.
function partir(filas) {
  if (filas.length < 20 || innerWidth < 1200) return [filas];
  let i = Math.floor(filas.length / 2);
  while (i < filas.length && cu(filas[i].s).cuenca === cu(filas[i - 1].s).cuenca) i++;
  return i >= filas.length ? [filas] : [filas.slice(0, i), filas.slice(i)];
}
// ---------- periodo: calendario, ranking de días con lluvia y matriz estación × día ----------
// Día con lluvia: más de 0.5 mm en el día de 07 a 07 h (umbral propuesto por Rony; por confirmar para todo el tablero).
const UMBRAL_DIA = 0.5;
let periodo = 7, soloLluvia = false, mapaMet = 'total', ultPeriodo = null;
const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Set', 'Oct', 'Nov', 'Dic'];
function rangoPeriodo(dia) {
  const n = periodo === 'anio' ? 365 : periodo;
  return Array.from({ length: n }, (_, i) => sumarDia(dia, i - n + 1));
}
// Resumen diario que arma dev-3d desde la API del SENAMHI (mes cerrado, con control de calidad). Manda sobre el
// archivo propio del tablero en los días que tiene; el archivo propio cubre lo que aún no llega.
const resumenAnio = {};
async function resumen(anio) {
  if (!(anio in resumenAnio)) resumenAnio[anio] = getJSON(`data/resumen/resumen_diario_${anio}.json`).then(r => {
    if (!r) return null;
    const idx = {}; for (const [cod, filas] of Object.entries(r.dias || {})) { idx[cod] = {}; for (const [d, mm, horas, completo, excl] of filas) idx[cod][d] = { mm, horas, completo, excl, api: true }; }
    return { idx, leyenda: r.leyenda, meses: r.meses_con_crudo || [] };
  });
  return resumenAnio[anio];
}
async function datosPeriodo(zona, dia) {
  const dias = rangoPeriodo(dia);
  const res = (await Promise.all([...new Set(dias.map(d => d.slice(0, 4)))].map(resumen))).filter(Boolean);
  const deApi = (cod, d) => { for (const r of res) { const x = r.idx[cod]?.[d]; if (x && x.mm != null) return x; } return null; };
  const disp = new Set([...(estado.dias_ema || []), hoyLima(), sumarDia(hoyLima(), -1)]);
  const need = [...new Set(dias.flatMap(d => [sumarDia(d, -1), d]))].filter(d => disp.has(d));
  const regs = Object.fromEntries(await Promise.all(need.map(async d => [d, await emaDia(d)])));
  const filas = estaciones.filter(s => s.zona === zona).map(s => ({ s, v: dias.map(d => deApi(s.cod, d) || ((regs[d] || regs[sumarDia(d, -1)]) ? dia0707(regs[sumarDia(d, -1)]?.[s.cod], regs[d]?.[s.cod]) : null)) }));
  const nApi = filas.reduce((a, f) => a + f.v.filter(x => x?.api).length, 0);
  return ultPeriodo = { zona, dia, periodo, dias, filas, nApi, leyenda: res[0]?.leyenda };
}
function calendario(dias, filas) {
  const info = new Map(dias.map((d, i) => {
    const vs = filas.map(f => ({ f, x: f.v[i] })).filter(o => o.x);
    if (!vs.length) return [d, null];
    vs.sort((a, b) => b.x.mm - a.x.mm);
    return [d, { max: vs[0].x.mm, est: vs[0].f.s.nom, n: vs.filter(o => o.x.mm > UMBRAL_DIA).length, con: vs.length }];
  }));
  const meses = [...new Set(dias.map(d => d.slice(0, 7)))];
  const filasCal = meses.map(m => `<tr><th>${MESES[+m.slice(5) - 1]}${meses.length > 12 || m.slice(0, 4) !== dias[dias.length - 1].slice(0, 4) ? ' ' + m.slice(2, 4) : ''}</th>${Array.from({ length: 31 }, (_, k) => {
    const d = `${m}-${String(k + 1).padStart(2, '0')}`;
    if (sumarDia(d, 0) !== d || !info.has(d)) return '<td class="fuera"></td>';
    const o = info.get(d);
    if (!o) return `<td class="nd" title="${fmtDia(d)}: sin archivo"></td>`;
    const t = `${fmtDia(d)} (${rangoDia(d)}): máximo ${o.max} mm en ${o.est}; ${o.n} de ${o.con} estaciones con más de ${UMBRAL_DIA} mm`;
    return o.max > UMBRAL_DIA ? `<td class="${o.n >= 2 ? 'varias' : ''}" style="${colorLluvia(o.max)}" title="${esc(t)}">${o.max >= 10 ? Math.round(o.max) : o.max}</td>` : `<td class="seco" title="${esc(t)}"></td>`;
  }).join('')}</tr>`).join('');
  return `<table class="cal"><tr><th></th>${Array.from({ length: 31 }, (_, k) => `<th>${k + 1}</th>`).join('')}</tr>${filasCal}</table><p class="sin">Número: lluvia del día en la estación que más registró. Con borde negro: dos o más estaciones pasaron ${UMBRAL_DIA} mm. Gris: ninguna. Rayado: sin archivo.</p>`;
}
function ranking(filas, n = 15) {
  const r = filas.map(f => { const con = f.v.filter(x => x).length; return { f, con, ll: f.v.filter(x => x?.mm > UMBRAL_DIA).length, sd: f.v.length - con }; })
    .filter(o => o.con).sort((a, b) => b.ll - a.ll || a.f.s.nom.localeCompare(b.f.s.nom));
  const max = Math.max(1, ...r.map(o => o.ll));
  const fila = o => `<div class="rk" data-cod="${esc(o.f.s.cod)}"><span class="rk-n">${esc(o.f.s.nom)} <span class="sin">${esc(cu(o.f.s).cuenca)}</span></span><span class="rk-b"><i style="width:${100 * o.ll / max}%"></i></span><span class="rk-v"><b>${o.ll}</b> <span class="sin">${Math.round(100 * o.ll / o.con)} % de ${o.con} días${o.sd ? ` · sin dato ${o.sd}` : ''}</span></span></div>`;
  return r.slice(0, n).map(fila).join('') + (r.length > n ? `<details><summary class="sin">Ver las ${r.length - n} restantes</summary>${r.slice(n).map(fila).join('')}</details>` : '');
}
async function verDias(zona, dia) {
  const { dias, filas: todas, nApi, leyenda: ley } = await datosPeriodo(zona, dia);
  const filas = todas.filter(f => f.v.some(x => x != null)); filas.sort(porCuenca);
  const txtPer = periodo === 'anio' ? `últimos 12 meses, del ${fmtDia(dias[0])}/${dias[0].slice(2, 4)} al ${fmtDia(dia)}/${dia.slice(2, 4)}` : `últimos ${periodo} días hasta el ${fmtDia(dia)}`;
  const conArch = dias.filter((d, i) => todas.some(f => f.v[i])).length;
  $('per-nota').textContent = `Periodo: ${txtPer}. Cada día va de 07 h del día anterior a 07 h del día. Día con lluvia: más de ${UMBRAL_DIA} mm. Hay dato para ${conArch} de ${dias.length} días. ${nApi ? `Los meses cerrados vienen del resumen diario armado con la API del SENAMHI (con control de calidad); los días recientes, del archivo del tablero. ${ley || ''}` : 'Por ahora solo hay el archivo del tablero, desde el 28/12/2026.'}`;
  $('per-cal').innerHTML = calendario(dias, todas);
  $('rk-tit').textContent = `Días con más de ${UMBRAL_DIA} mm, por estación`;
  $('per-rk').innerHTML = ranking(todas) || '<p class="sin">Sin datos en el periodo.</p>';
  const cols = dias.map((d, i) => i).filter(i => !soloLluvia || filas.some(f => f.v[i]?.mm > UMBRAL_DIA));
  $('dias-tit').textContent = `Lluvia por día y estación${soloLluvia ? `: ${cols.length} días con lluvia` : ''}`;
  const cab = `<tr><th class="name"></th>${cols.map(i => `<th title="${rangoDia(dias[i])}">${fmtDia(dias[i])}</th>`).join('')}</tr>`;
  const fila = f => `<tr><td class="name" data-cod="${esc(f.s.cod)}">${etiq(f.s)}</td>${cols.map(i => f.v[i]).map(x => x == null ? '<td class="nd"></td>' : x.mm === 0 && x.completo ? '<td class="cero"></td>' : `<td style="${colorLluvia(x.mm)}"${x.completo ? '' : ` class="inc" title="Incompleto: ${x.horas} de 24 horas con dato"`}>${mmInc(x)}</td>`).join('')}</tr>`;
  const tabla = fs => `<div class="scroll"><table class="matriz dias">${cab}${conGrupos(fs, fila, cols.length)}</table></div>`;
  $('dias-wrap').innerHTML = !filas.length || !cols.length ? '<p class="sin">No hay días que mostrar en este periodo.</p>'
    : cols.length <= 10 ? (p => p.length > 1 ? `<div class="dos">${p.map(tabla).join('')}</div>` : tabla(filas))(partir(filas)) : tabla(filas);
  alFinal('#dias-wrap .scroll, #per-cal');
  if (subEma === 'mapa' && mapaMet === 'dias') verMapa();
}

// ---------- convencional contra automática ----------
function km(a, b) { const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos((a.lat + b.lat) / 2 * r), y = (b.lat - a.lat) * r; return 6371 * Math.hypot(x, y); }
// Lluvia de la automática de 07 h del día D a 07 h del día D+1, como la convencional.
const difiere = (c, a) => Math.abs(c - a) > Math.max(1, 0.15 * Math.max(c, a));
let convModo = 'dif';
// Convencional menos automática: naranja si midió más la convencional, azul si la automática; gris hasta 1 mm.
function colorDif(d) {
  const a = Math.abs(d); if (a <= 1) return 'background:#f1f3f5;color:#5b6672';
  const i = a <= 5 ? 0 : a <= 20 ? 1 : 2;
  return `background:${(d > 0 ? ['#fde0c5', '#f4a261', '#c2410c'] : ['#d6e6f5', '#6fa8dc', '#1d4f91'])[i]};color:${i === 2 ? '#fff' : '#16202a'}`;
}
async function verConv(zona, dia) {
  const { dias, pares } = await paresConv(zona, dia);
  pares.sort(porCuenca);
  const conDif = pares.filter(p => p.nmal);
  $('conv-resumen').textContent = !pares.length ? 'No hay convencionales con dato cerca de una automática en esta zona.'
    : conDif.length ? `De ${pares.length} pares, ${conDif.length} muestran diferencias de más de 1 mm y de más del 15 %: ${conDif.sort((a, b) => b.nmal - a.nmal).map(p => `${p.c.nom} (${p.nmal} ${p.nmal === 1 ? 'día' : 'días'})`).join(', ')}.`
    : `Los ${pares.length} pares coinciden en los días con dato completo.`;
  pares.sort(porCuenca);
  const celdaVal = x => x.cv == null && !x.au ? '<td class="nd"></td>'
    : `<td class="${x.mal ? 'mal' : ''}" title="convencional / automática">${x.cv ?? '–'}${x.prov && x.cv != null ? '?' : ''}<br><span class="sin">${x.au ? mmInc(x.au) : '–'}</span></td>`;
  const celdaDif = x => {
    if (x.cv == null && !x.au) return '<td class="nd"></td>';
    const t = `convencional ${x.cv ?? 'sin dato'}${x.prov ? ' (parcial)' : ''} · automática ${x.au ? mmInc(x.au) : 'sin dato'}`;
    if (x.cv == null || !x.au?.completo || x.prov) return `<td title="${t}"><span class="sin">${x.cv == null ? '–' : x.prov ? '?' : '*'}</span></td>`;
    const d = Math.round((x.cv - x.au.mm) * 10) / 10;
    return `<td style="${colorDif(d)}" title="${t}">${d > 0 ? '+' : ''}${d}</td>`;
  };
  const celda = convModo === 'dif' ? celdaDif : celdaVal;
  $('tabla-conv').classList.toggle('conv-dif', convModo === 'dif');
  $('tabla-conv').innerHTML = `<tr><th class="name"></th>${dias.map(d => `<th title="${rangoDia(d)}">${fmtDia(d)}</th>`).join('')}</tr>` +
    conGrupos(pares, p => `<tr><td class="name">${esc(p.c.nom)} <span class="alt">${p.c.cate} · ${p.d < 0.1 ? 'mismo sitio' : p.d.toFixed(1) + ' km'} de ${esc(p.s.nom)}</span></td>${p.celdas.map(celda).join('')}</tr>`, 7);
  alFinal('#ema-conv .scroll');
}

// ---------- aeropuertos ----------
const hr = (t, td) => (t == null || td == null) ? null : Math.round(100 * Math.exp(17.625 * td / (243.04 + td)) / Math.exp(17.625 * t / (243.04 + t)));
async function verAero() {
  const dia = $('dia-aero').value || hoyLima();
  const m = await getJSON(`data/metar/${dia}.json`) || {};
  const aer = estado.aeropuertos;
  const filas = Object.keys(aer).map(id => {
    const horas = m[id] || {}; const k = Object.keys(horas).sort().pop(); const o = k ? horas[k] : null;
    return { id, o };
  });
  const conWx = filas.some(f => f.o?.wxString);
  $('tabla-metar').innerHTML = `<tr><th>Aeropuerto</th><th>Hora</th><th>T (°C)</th><th>Td (°C)</th><th>HR (%)</th><th>Viento</th><th>Presión (hPa)</th>${conWx ? '<th>Tiempo presente</th>' : ''}</tr>` +
    filas.map(({ id, o }) => o ? `<tr><td>${esc(aer[id])} <span class="sin">${id}</span></td><td>${esc(o.hora)}</td><td>${o.temp ?? ''}</td><td>${o.dewp ?? ''}</td><td>${hr(o.temp, o.dewp) ?? ''}</td><td>${o.wdir ?? ''}° ${o.wspd ?? ''} kt${o.wgst ? ' (ráf. ' + o.wgst + ')' : ''}</td><td>${o.altim ?? ''}</td>${conWx ? `<td>${esc(o.wxString || '')}</td>` : ''}</tr>` : `<tr><td>${esc(aer[id])}</td><td colspan="7" class="sin">sin METAR ese día</td></tr>`).join('');
  const id = $('aero').value || 'SPJC';
  const horas = m[id] || {};
  const ks = Object.keys(horas).sort();
  const base = Date.parse(dia + 'T00:00:00-05:00') / 1000;
  const xs = ks.map(k => base + (+k.slice(0, 2)) * 3600 + (+k.slice(3, 5)) * 60);
  const T = ks.map(k => horas[k].temp), Td = ks.map(k => horas[k].dewp), H = ks.map(k => hr(horas[k].temp, horas[k].dewp)), W = ks.map(k => horas[k].wspd);
  $('g-aero').innerHTML = '';
  grafico($('g-aero'), 'Temperatura y punto de rocío (°C)', [xs, T, Td], [{ label: 'T', stroke: '#c0392b' }, { label: 'Td', stroke: '#1f6fb5' }], { height: 210 });
  grafico($('g-aero'), 'Humedad relativa (%)', [xs, H], [{ label: 'HR', stroke: '#0b2e5c' }], { height: 210 });
  grafico($('g-aero'), 'Viento (kt)', [xs, W], [{ label: 'Viento', stroke: '#2e7d32' }], { height: 210 });
  $('raw-metar').textContent = ks.map(k => horas[k].rawOb).join('\n');
}

// ---------- gráficos ----------
const graficos = [];
function grafico(cont, titulo, data, series, extra = {}) {
  const d = document.createElement('div'); d.className = 'g';
  d.innerHTML = `<div class="tit">${esc(titulo)}</div>`; cont.appendChild(d);
  const w = Math.max(280, d.clientWidth || cont.clientWidth || 800);
  const opts = {
    width: w, height: extra.height || 240,
    scales: { x: { time: true }, ...(extra.scales || {}) },
    series: [{ label: 'Hora', value: (u, v) => v == null ? '' : new Date((v - 5 * 3600) * 1000).toISOString().slice(5, 16).replace('T', ' ') }, ...series.map(s => ({ width: 2, spanGaps: false, ...s }))],
    axes: [{ space: 70, incrs: [3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400], values: (u, ts) => ts.map(t => { const x = new Date((t - 5 * 3600) * 1000); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')} ${String(x.getUTCHours()).padStart(2, '0')}h`; }) }, ...(extra.ejes || [{}])],
    hooks: extra.hooks || {},
  };
  if (typeof uPlot === 'undefined') { d.insertAdjacentHTML('beforeend', '<p class="sin">No cargó la librería de gráficos.</p>'); return; }
  const u = new uPlot(opts, data, d); graficos.push([u, d, cont]);
}
let rto; addEventListener('resize', () => { clearTimeout(rto); rto = setTimeout(() => graficos.forEach(([u, c]) => u.setSize({ width: Math.max(280, c.clientWidth), height: u.height })), 200); });

// ---------- modelos ----------
const PUNTOS = [
  { id: 'SPJC', nom: 'Lima (aeropuerto Jorge Chávez)', lat: -12.024, lon: -77.113, metar: 'SPJC' },
  { id: '472A0766', nom: 'Villa María del Triunfo (EMA)', ema: '472A0766' },
  { id: '112181', nom: 'Campo de Marte (EMA)', ema: '112181' },
  { id: 'SPME', nom: 'Tumbes (aeropuerto)', lat: -3.553, lon: -80.381, metar: 'SPME' },
  { id: 'SPYL', nom: 'Talara (aeropuerto)', lat: -4.576, lon: -81.254, metar: 'SPYL' },
  { id: 'SPUR', nom: 'Piura (aeropuerto)', lat: -5.205, lon: -80.616, metar: 'SPUR' },
  { id: '472F7636', nom: 'Morropón (EMA)', ema: '472F7636' },
  { id: '472F6540', nom: 'Chulucanas (EMA)', ema: '472F6540' },
  { id: '472FD6CE', nom: 'Lancones (EMA)', ema: '472FD6CE' },
  { id: 'SPHI', nom: 'Chiclayo (aeropuerto)', lat: -6.787, lon: -79.828, metar: 'SPHI' },
  { id: 'SPRU', nom: 'Trujillo (aeropuerto)', lat: -8.081, lon: -79.109, metar: 'SPRU' },
];
const VARS = [
  { v: 'precipitation', nom: 'Lluvia por hora (mm)', obs: 'pp' },
  { v: 'temperature_2m', nom: 'Temperatura a 2 m (°C)', obs: 'temp' },
  { v: 'dew_point_2m', nom: 'Punto de rocío (°C)', obs: 'dewp' },
  { v: 'relative_humidity_2m', nom: 'Humedad relativa (%)', obs: 'hr' },
  { v: 'wind_speed_10m', nom: 'Viento a 10 m (km/h)', obs: 'wspd' },
  { v: 'cape', nom: 'CAPE (J/kg)' },
  { v: 'total_column_integrated_water_vapour', nom: 'Agua precipitable (kg/m², igual a mm)' },
];
const MODELOS = [['gfs_seamless', 'GFS', '#d35400'], ['ecmwf_ifs025', 'ECMWF', '#1f6fb5'], ['icon_seamless', 'ICON', '#2e7d32']];
async function obsPunto(p, variable, dias) {
  // devuelve [ts[], val[]] observados por hora
  const xs = [], ys = [];
  if (p.metar) {
    const ms = await Promise.all(dias.map(d => getJSON(`data/metar/${d}.json`)));
    ms.forEach((m, i) => { const horas = m?.[p.metar] || {}; const base = Date.parse(dias[i] + 'T00:00:00-05:00') / 1000;
      Object.keys(horas).sort().forEach(k => { const o = horas[k]; let y = null;
        if (variable.obs === 'temp') y = o.temp; else if (variable.obs === 'dewp') y = o.dewp; else if (variable.obs === 'hr') y = hr(o.temp, o.dewp); else if (variable.obs === 'wspd') y = o.wspd == null ? null : Math.round(o.wspd * 1.852);
        if (y != null) { xs.push(base + (+k.slice(0, 2)) * 3600 + (+k.slice(3, 5)) * 60); ys.push(y); } }); });
  } else if (p.ema && (variable.obs === 'pp' || variable.obs === 'temp')) {
    const z = estaciones.find(e => e.cod === p.ema)?.zona; if (z) await cargarVivo(z);
    const regs = await Promise.all(dias.map(d => emaDia(d)));
    regs.forEach((r, i) => { const sig = regs[i + 1]; const h = horaria(r?.[p.ema], sig?.[p.ema], variable.obs === 'pp' ? 'pp' : 't'); const base = Date.parse(dias[i] + 'T00:00:00-05:00') / 1000;
      h.forEach((y, k) => { if (y != null) { xs.push(base + (variable.obs === 'pp' ? k + 1 : k) * 3600); ys.push(y); } }); });
  }
  return [xs, ys];
}
async function verModelos() {
  const p = PUNTOS.find(x => x.id === $('punto').value) || PUNTOS[0];
  const variable = VARS.find(x => x.v === $('variable').value) || VARS[0];
  if (p.ema && p.lat == null) { const s = estaciones.find(e => e.cod === p.ema); if (s) { p.lat = s.lat; p.lon = s.lon; } }
  $('mod-titulo').textContent = `${variable.nom} en ${p.nom}: 3 días atrás y 4 adelante`;
  $('mod-nota').textContent = 'Consultando modelos…';
  $('g-mod').innerHTML = '';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&hourly=${variable.v}&models=${MODELOS.map(m => m[0]).join(',')}&past_days=3&forecast_days=4&timezone=GMT`;
  let r;
  try { r = await (await fetch(url)).json(); } catch (e) { $('mod-nota').textContent = 'No respondió Open-Meteo. Intenta en unos minutos.'; return; }
  const xs = r.hourly.time.map(t => Date.parse(t + 'Z') / 1000);
  const dias = [-3, -2, -1, 0].map(n => sumarDia(hoyLima(), n));
  const [ox, oy] = await obsPunto(p, variable, dias);
  // unir observación al eje del modelo (por hora exacta)
  const idx = new Map(xs.map((x, i) => [x, i]));
  const obs = xs.map(() => null);
  ox.forEach((x, i) => { const j = idx.get(Math.round(x / 3600) * 3600); if (j != null) obs[j] = oy[i]; });
  const data = [xs, ...MODELOS.map(m => r.hourly[`${variable.v}_${m[0]}`] || xs.map(() => null))];
  const series = MODELOS.map(m => ({ label: m[1], stroke: m[2] }));
  if (ox.length) { data.push(obs); series.push({ label: 'Observado', stroke: '#000', width: 0, points: { show: true, size: 6, fill: '#000' } }); }
  const ahora = Date.now() / 1000;
  $('mod-nota').textContent = `Punto del modelo: ${r.latitude?.toFixed?.(2)}, ${r.longitude?.toFixed?.(2)}. ${ox.length ? 'Con observación superpuesta.' : 'Sin observación para esta variable en este punto.'}`;
  grafico($('g-mod'), variable.nom, data, series, { height: 320, hooks: { draw: [u => { const x = u.valToPos(ahora, 'x', true); const c = u.ctx; c.save(); c.strokeStyle = '#888'; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore(); }] } });
}

// ---------- satélite ----------
const SAT = [
  ['nsa/13', 'Infrarrojo (banda 13), norte de Sudamérica', 'Topes fríos (colores) indican nubes de desarrollo vertical. Cubre Ecuador y el norte del Perú.'],
  ['nsa/GEOCOLOR', 'Color natural (GeoColor), norte de Sudamérica', 'De día, color real; de noche, nubes bajas en rosado y luces de ciudades.'],
  ['ssa/13', 'Infrarrojo (banda 13), sur de Sudamérica', 'Cubre todo el Perú, incluida Lima.'],
  ['ssa/09', 'Vapor de agua medio (banda 9), sur de Sudamérica', 'Humedad en niveles medios; zonas oscuras, aire seco.'],
  ['ssa/GEOCOLOR', 'Color natural (GeoColor), sur de Sudamérica', ''],
];
function verSat(i = 0) {
  const [p, tit, nota] = SAT[i];
  document.querySelectorAll('#sat-sel button').forEach((b, k) => b.classList.toggle('on', k === i));
  $('sat-titulo').textContent = tit;
  const base = `https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/${p}/`;
  $('sat-img').src = base + '1800x1080.jpg?t=' + Math.floor(Date.now() / 300000);
  $('sat-link').href = base + 'GOES19-' + p.split('/')[0].toUpperCase() + '-' + p.split('/')[1] + '-900x540.gif';
  $('sat-nota').textContent = `${nota} Última imagen de NOAA STAR (GOES-19), se renueva cada 10 min. Toca la imagen para abrir la animación (pesa ~8 MB).`;
}

// ---------- utilidades comunes de las vistas nuevas ----------
const esCelular = () => matchMedia('(max-width:640px)').matches;
const r1 = x => x == null ? null : Math.round(x * 10) / 10;
const ahoraLima = () => new Date(Date.now() - 5 * 3600e3);
const horasDesde = s => s ? (Date.now() - Date.parse(s.replace(' ', 'T') + ':00-05:00')) / 3600e3 : null;
async function getExt(url) { try { const r = await fetch(url); return r.ok ? await r.json() : null; } catch (e) { return null; } }
const tarjeta = (tit, cuerpo, enlace) => `<article class="card"><h3>${tit}</h3>${cuerpo}${enlace ? `<p class="mas"><a href="${enlace[0]}"${enlace[0].startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${enlace[1]}</a></p>` : ''}</article>`;

// Lluvia de las últimas 24 h por estación, uniendo ayer y hoy (archivo + en vivo).
// Lluvia del último día cerrado (07 a 07 h) por estación, con su hora más lluviosa.
async function diaZona(zona, d) {
  await cargarVivo(zona);
  const [a, b] = await Promise.all([emaDia(sumarDia(d, -1)), emaDia(d)]);
  return estaciones.filter(s => s.zona === zona).map(s => ({ s, x: dia0707(a?.[s.cod], b?.[s.cod]), mh: maxVal(horas0707(a?.[s.cod], b?.[s.cod])) }))
    .filter(f => f.x).sort((p, q) => q.x.mm - p.x.mm);
}
async function lluvia24(zona) {
  await cargarVivo(zona);
  const hoy = hoyLima(), ayer = sumarDia(hoy, -1);
  const [a, b] = await Promise.all([emaDia(ayer), emaDia(hoy)]);
  const t = ahoraLima(); const slotAhora = t.getUTCHours() * 6 + Math.floor(t.getUTCMinutes() / 10);
  return estaciones.filter(s => s.zona === zona).map(s => {
    const v = [...(a?.[s.cod]?.pp || Array(144).fill(null)), ...(b?.[s.cod]?.pp || Array(144).fill(null))].slice(slotAhora + 1, slotAhora + 145);
    const x = v.filter(y => y != null);
    return { s, mm: x.length ? r1(x.reduce((p, q) => p + q, 0)) : null };
  }).filter(f => f.mm != null).sort((p, q) => q.mm - p.mm);
}

// ---------- convencional contra automática, cálculo reutilizable ----------
// Día D (fecha de lectura): convencional = valor SENAMHI del día D-1; automática = 07 h de D-1 a 07 h de D.
async function paresConv(zona, dia) {
  const dias = Array.from({ length: 7 }, (_, i) => sumarDia(dia, i - 6));
  const regs = await Promise.all([sumarDia(dia, -7), ...dias].map(d => emaDia(d)));
  const autos = estaciones.filter(s => s.zona === zona);
  const pares = [];
  for (const c of Object.values(conv)) {
    if (c.zona !== zona) continue;
    let mejor = null, dmin = 3;
    for (const s of autos) { const d = km(c, s); if (d < dmin) { dmin = d; mejor = s; } }
    if (!mejor) continue;
    const celdas = dias.map((d, i) => {
      const cv = convLect(c, d), prov = d === hoyLima() && convProvisional(d);
      const au = dia0707(regs[i]?.[mejor.cod], regs[i + 1]?.[mejor.cod]);
      return { cv, au, prov, mal: cv != null && !prov && au && au.completo ? difiere(cv, au.mm) : false };
    });
    if (!celdas.some(x => x.cv != null)) continue;
    pares.push({ s: mejor, c, d: dmin, celdas, nmal: celdas.filter(x => x.mal).length });
  }
  return { dias, pares };
}

// ---------- puntos de pronóstico ----------
function puntosConCoord() {
  for (const p of PUNTOS) if (p.ema && p.lat == null) { const s = estaciones.find(e => e.cod === p.ema); if (s) { p.lat = s.lat; p.lon = s.lon; } }
  return PUNTOS.filter(p => p.lat != null);
}
// Probabilidad de lluvia diaria con los 51 miembros del ensamble de ECMWF (vía Open-Meteo).
async function probEnsamble(puntos, dias = 5) {
  const url = `https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${puntos.map(p => p.lat).join(',')}&longitude=${puntos.map(p => p.lon).join(',')}&daily=precipitation_sum&models=ecmwf_ifs025&forecast_days=${dias}&timezone=America/Lima`;
  let r = await getExt(url); if (!r) return null; if (!Array.isArray(r)) r = [r];
  return r.map((x, i) => {
    const claves = Object.keys(x.daily).filter(k => k.startsWith('precipitation_sum'));
    const porDia = x.daily.time.map((t, j) => {
      const v = claves.map(k => x.daily[k][j]).filter(y => y != null).sort((a, b) => a - b);
      const p = u => v.length ? Math.round(100 * v.filter(y => y >= u).length / v.length) : null;
      return { dia: t, n: v.length, p1: p(1), p10: p(10), p25: p(25), p50: p(50), med: v.length ? r1(v[Math.floor(v.length / 2)]) : null, p90: v.length ? r1(v[Math.floor(v.length * 0.9)]) : null };
    });
    return { p: puntos[i], porDia };
  });
}
// Tendencia entre corridas: lluvia de mañana según la corrida de hoy, la de ayer y la de anteayer.
async function tendencia(puntos, modelo) {
  const url = `https://previous-runs-api.open-meteo.com/v1/forecast?latitude=${puntos.map(p => p.lat).join(',')}&longitude=${puntos.map(p => p.lon).join(',')}&hourly=precipitation_previous_day1,precipitation_previous_day2,precipitation_previous_day3&models=${modelo}&forecast_days=3&timezone=America/Lima`;
  let r = await getExt(url); if (!r) return null; if (!Array.isArray(r)) r = [r];
  const man = sumarDia(hoyLima(), 1);
  return r.map((x, i) => {
    const idx = x.hourly.time.map((t, j) => t.startsWith(man) ? j : -1).filter(j => j >= 0);
    const suma = k => { const v = idx.map(j => x.hourly[k]?.[j]).filter(y => y != null); return v.length === 24 ? r1(v.reduce((a, b) => a + b, 0)) : null; };
    // previous_dayN = pronóstico emitido N días antes de la hora pronosticada: para mañana, day1 es la corrida de hoy.
    return { p: puntos[i], hoy: suma('precipitation_previous_day1'), ayer: suma('precipitation_previous_day2'), ante: suma('precipitation_previous_day3') };
  });
}
const colorProb = p => p == null ? '' : p >= 70 ? 'background:#5b2a86;color:#fff' : p >= 40 ? 'background:#1f6fb5;color:#fff' : p >= 15 ? 'background:#9ecae1' : p > 0 ? 'background:#e8f1f8' : '';

async function verProb() {
  const pts = puntosConCoord();
  $('prob-nota').textContent = 'Consultando el ensamble de ECMWF…';
  const [ens, tg, te] = await Promise.all([probEnsamble(pts), tendencia(pts, 'gfs_seamless'), tendencia(pts, 'ecmwf_ifs025')]);
  if (!ens) { $('prob-nota').textContent = 'No respondió Open-Meteo. Intenta en unos minutos.'; return; }
  const dias = ens[0].porDia.map(d => d.dia);
  $('prob-nota').textContent = `Ensamble de ECMWF (${ens[0].porDia[0].n} miembros), lluvia del día de 00 a 24 h de Lima. En cada casilla: probabilidad de superar 10 mm y, debajo, la mediana y el percentil 90 de los miembros.`;
  $('tabla-prob').innerHTML = `<tr><th class="name"></th>${dias.map(d => `<th>${fmtDia(d)}</th>`).join('')}</tr>` +
    ens.map(e => `<tr><td class="name">${esc(e.p.nom)}</td>${e.porDia.map(d => `<td style="${colorProb(d.p10)}" title="≥1 mm: ${d.p1} %, ≥10 mm: ${d.p10} %, ≥25 mm: ${d.p25} %, ≥50 mm: ${d.p50} %">${d.p10 ?? ''} %<br><span class="mini">${d.med} · ${d.p90}</span></td>`).join('')}</tr>`).join('');
  const v = x => x ?? '–';
  const cambio = x => x && x.hoy != null && x.ayer != null ? (x.hoy > x.ayer ? '▲' : x.hoy < x.ayer ? '▼' : '=') : '';
  $('tabla-tend').innerHTML = `<tr><th></th><th colspan="4" style="color:#d35400">GFS</th><th colspan="4" style="color:#1f6fb5">ECMWF</th></tr><tr><th class="name"></th>${'<th>Anteayer</th><th>Ayer</th><th>Hoy</th><th></th>'.repeat(2)}</tr>` +
    pts.map((p, i) => { const g = tg?.[i], e = te?.[i]; return `<tr><td>${esc(p.nom.replace(/ \(.*\)/, ''))}</td><td>${v(g?.ante)}</td><td>${v(g?.ayer)}</td><td><b>${v(g?.hoy)}</b></td><td>${cambio(g)}</td><td>${v(e?.ante)}</td><td>${v(e?.ayer)}</td><td><b>${v(e?.hoy)}</b></td><td>${cambio(e)}</td></tr>`; }).join('');
  $('tend-titulo').textContent = `Lluvia prevista para mañana ${fmtDia(sumarDia(hoyLima(), 1))} (mm), corrida tras corrida`;
}

// ---------- ingredientes ----------
const INGR = [
  ['total_column_integrated_water_vapour', 'Humedad: agua precipitable (mm)', 'Cuánta agua hay en la columna. En la costa norte, valores sobre 50 mm acompañan los días de lluvia fuerte en eventos cálidos.', ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless']],
  ['relative_humidity_700hPa', 'Humedad en niveles medios: HR en 700 hPa (%)', 'Aire seco en niveles medios frena la convección profunda aunque haya humedad abajo.', ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless']],
  ['cape', 'Inestabilidad: CAPE (J/kg)', 'Energía disponible para que una burbuja suba. Pocas centenas bastan en el trópico si hay humedad y disparo.', ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless']],
  ['convective_inhibition', 'Freno: inhibición convectiva, CIN (J/kg)', 'Energía que hay que vencer para iniciar la convección. Cuanto más alto el valor, más freno (típico bajo la inversión de la costa).', ['gfs_seamless']],
  ['wind_speed_850hPa', 'Ascenso y aporte: viento en 850 hPa (km/h)', 'Flujo de niveles bajos que trae la humedad del Pacífico o de la Amazonía; mira la dirección en el detalle.', ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless']],
  ['wind_speed_200hPa', 'Altura: viento en 200 hPa (km/h)', 'Viento en altura; la divergencia en 200 hPa favorece el ascenso de gran escala.', ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless']],
];
async function verIngr() {
  const pts = puntosConCoord();
  if (!$('ingr-punto').options.length) $('ingr-punto').innerHTML = pts.map(p => `<option value="${p.id}">${esc(p.nom)}</option>`).join('');
  const p = pts.find(x => x.id === $('ingr-punto').value) || pts[0];
  $('ingr-titulo').textContent = `Ingredientes de la lluvia en ${p.nom}: 2 días atrás y 4 adelante`;
  $('g-ingr').innerHTML = ''; $('ingr-nota').textContent = 'Consultando modelos…';
  const vars = INGR.map(x => x[0]).join(',') + ',wind_direction_850hPa,precipitation';
  const r = await getExt(`https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&hourly=${vars}&models=gfs_seamless,ecmwf_ifs025,icon_seamless&past_days=2&forecast_days=4&timezone=GMT`);
  if (!r) { $('ingr-nota').textContent = 'No respondió Open-Meteo. Intenta en unos minutos.'; return; }
  $('ingr-nota').textContent = `Punto del modelo: ${r.latitude.toFixed(2)}, ${r.longitude.toFixed(2)}. La línea vertical marca ahora.`;
  const xs = r.hourly.time.map(t => Date.parse(t + 'Z') / 1000);
  const ahora = Date.now() / 1000;
  const linea = { hooks: { draw: [u => { const x = u.valToPos(ahora, 'x', true); const c = u.ctx; c.save(); c.strokeStyle = '#888'; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore(); }] }, height: esCelular() ? 180 : 190 };
  const g = $('g-ingr');
  const lluvia = MODELOS.map(m => r.hourly[`precipitation_${m[0]}`] || xs.map(() => null));
  const celda = () => { const c = document.createElement('div'); c.className = 'celda'; g.appendChild(c); return c; };
  grafico(celda(), 'Resultado: lluvia por hora (mm)', [xs, ...lluvia], MODELOS.map(m => ({ label: m[1], stroke: m[2] })), linea);
  for (const [v, tit, expl, mods] of INGR) {
    const ms = MODELOS.filter(m => mods.includes(m[0]));
    const data = [xs, ...ms.map(m => r.hourly[`${v}_${m[0]}`] || xs.map(() => null))];
    if (data.slice(1).every(s => s.every(y => y == null))) continue;
    const c = celda();
    grafico(c, tit, data, ms.map(m => ({ label: m[1], stroke: m[2] })), linea);
    c.insertAdjacentHTML('beforeend', `<p class="nota expl">${esc(expl)}</p>`);
  }
}

// ---------- verificación de modelos contra estaciones ----------
async function verVerif() {
  const zona = $('verif-zona').value || 'norte';
  const dia = $('verif-dia').value || ultimoDiaCerrado();
  const lista = estaciones.filter(s => s.zona === zona);
  $('verif-nota').textContent = 'Consultando SENAMHI y las corridas anteriores de los modelos…';
  // El guardado de las 06:30 no trae la hora de 06 a 07 h: para los dos últimos días hace falta lo que llega en vivo.
  if (dia >= sumarDia(hoyLima(), -1)) await cargarVivo(zona);
  const [regAnt, reg] = await Promise.all([emaDia(sumarDia(dia, -1)), emaDia(dia)]);
  const obs = lista.map(s => { const x = dia0707(regAnt?.[s.cod], reg?.[s.cod]); return { s, mm: x?.completo ? x.mm : null }; });
  const ninc = lista.length - obs.filter(o => o.mm != null).length;
  const con = obs.filter(o => o.mm != null);
  if (!con.length) { $('verif-nota').textContent = `No hay estaciones con las 24 horas del ${fmtDia(dia)} (${rangoDia(dia)}).`; $('tabla-verif').innerHTML = ''; $('verif-res').innerHTML = ''; return; }
  const lat = con.map(o => o.s.lat).join(','), lon = con.map(o => o.s.lon).join(',');
  const dd = Math.round((Date.parse(hoyLima()) - Date.parse(dia)) / 864e5) + 1;
  const pron = {};
  await Promise.all(MODELOS.map(async m => {
    let r = await getExt(`https://previous-runs-api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=precipitation_previous_day1&models=${m[0]}&past_days=${Math.min(dd + 1, 10)}&forecast_days=1&timezone=America/Lima`);
    if (!r) return; if (!Array.isArray(r)) r = [r];
    // Open-Meteo fecha cada hora por su final: «08:00» es lo caído de 07 a 08 h. Ventana: 08:00 de D-1 a 07:00 de D.
    const ini = `${sumarDia(dia, -1)}T08:00`, fin = `${dia}T07:00`;
    pron[m[0]] = r.map(x => { const v = x.hourly.time.map((t, j) => t >= ini && t <= fin ? x.hourly.precipitation_previous_day1[j] : null).filter(y => y != null); return v.length === 24 ? r1(v.reduce((a, b) => a + b, 0)) : null; });
  }));
  const res = MODELOS.filter(m => pron[m[0]]).map(m => {
    let n = 0, sumErr = 0, sumAbs = 0, ac = 0, fa = 0, pe = 0, cn = 0;
    con.forEach((o, i) => { const f = pron[m[0]][i]; if (f == null) return; n++; sumErr += f - o.mm; sumAbs += Math.abs(f - o.mm);
      const so = o.mm >= 1, sf = f >= 1; if (so && sf) ac++; else if (!so && sf) fa++; else if (so && !sf) pe++; else cn++; });
    return { m, n, sesgo: n ? r1(sumErr / n) : null, mae: n ? r1(sumAbs / n) : null, ac, fa, pe, cn };
  });
  $('verif-nota').textContent = `Lluvia del ${fmtDia(dia)} (${rangoDia(dia)}) en ${con.length} estaciones${ninc ? ` (${ninc} quedan fuera por tener horas sin dato)` : ''}, contra lo que cada modelo pronosticó con un día de anticipación (corrida del día anterior). El modelo es un promedio de celda de 10 a 25 km y la estación es un punto: en lluvia convectiva la diferencia es esperable.`;
  $('verif-res').innerHTML = `<table class="tabla"><tr><th>Modelo</th><th>Error medio (sesgo)</th><th>Error absoluto medio</th><th>Acertó lluvia</th><th>Lluvia no prevista</th><th>Falsa alarma</th><th>Acertó seco</th></tr>${res.map(x => `<tr><td><b style="color:${x.m[2]}">${x.m[1]}</b></td><td>${x.sesgo > 0 ? '+' : ''}${x.sesgo} mm</td><td>${x.mae} mm</td><td>${x.ac}</td><td>${x.pe}</td><td>${x.fa}</td><td>${x.cn}</td></tr>`).join('')}</table><p class="nota">Umbral de día con lluvia: 1 mm. Sesgo positivo: el modelo pronosticó más lluvia de la que cayó.</p>`;
  const filas = con.map((o, i) => ({ s: o.s, o: o.mm, f: MODELOS.map(m => pron[m[0]]?.[i]) }));
  filas.sort(porCuenca);
  const celda = (f, o) => f == null ? '<td class="nd"></td>' : `<td style="${colorLluvia(f)}" class="${Math.abs(f - o) > Math.max(5, 0.5 * Math.max(f, o)) ? 'lejos' : ''}">${f}</td>`;
  $('tabla-verif').innerHTML = `<tr><th class="name"></th><th>Observado</th>${MODELOS.map(m => `<th>${m[1]}</th>`).join('')}</tr>` +
    conGrupos(filas, f => `<tr><td class="name">${etiq(f.s)}</td><td style="${colorLluvia(f.o)}"><b>${f.o}</b></td>${f.f.map(x => celda(x, f.o)).join('')}</tr>`, 4);
}

// ---------- regional: Mesa de Sudamérica de WPC ----------
async function verRegional() {
  const h = (await getJSON('data/wpc/fxsa21.json')) || [];
  const sel = $('wpc-sel');
  if (!sel.options.length) sel.innerHTML = h.map((x, i) => `<option value="${i}">${esc(x.emision)}</option>`).join('');
  const x = h[+sel.value || 0];
  const es = x?.texto_es && !wpcIngles;
  $('wpc-idioma').hidden = !x?.texto_es;
  $('wpc-idioma').textContent = wpcIngles ? 'Ver en español' : 'Ver el original en inglés';
  $('wpc-aviso').textContent = x ? (es ? 'Traducción automática al español, revisada solo por formato. Ante una duda, manda el original.' : x.texto_es ? 'Original en inglés.' : 'Aún sin traducción: se traduce en la PC a las 06:30 y 18:30.') : '';
  $('wpc-texto').innerHTML = x ? (es ? x.texto_es : x.texto).split(/\n\s*\n/).map(q => `<p>${esc(q.trim()).replace(/\n/g, '<br>')}</p>`).join('') : 'Todavía no hay discusiones guardadas.';
  const t = Math.floor(Date.now() / 1800000);
  document.querySelectorAll('#v-reg img[data-src]').forEach(im => { im.src = im.dataset.src + '?t=' + t; });
}

// ---------- mi lectura ----------
const LECT = 'tablero-lectura';
const leerLect = () => { try { return JSON.parse(localStorage.getItem(LECT) || '{}'); } catch (e) { return {}; } };
async function verLectura() {
  const dia = hoyLima(); const L = leerLect();
  $('lect-dia').textContent = `Lectura del ${fmtDia(dia)}`;
  $('lect-texto').value = L[dia]?.texto || '';
  const previas = Object.keys(L).filter(d => d !== dia).sort().reverse();
  const out = [];
  for (const d of previas.slice(0, 20)) {
    // La lectura del día d se escribe de día; lo que pasó después es la lluvia de 07 h de d a 07 h de d+1 (día de lluvia d+1).
    const [a, b] = await Promise.all([emaDia(d), emaDia(sumarDia(d, 1))]);
    const tot = estaciones.filter(s => s.zona === 'norte').map(s => { const x = dia0707(a?.[s.cod], b?.[s.cod]); return { s, mm: x?.completo ? x.mm : null }; }).filter(x => x.mm != null).sort((p, q) => q.mm - p.mm);
    const obs = tot.length ? `Lo que pasó en el norte (${rangoDia(sumarDia(d, 1))}): lluvia en ${tot.filter(x => x.mm >= 1).length} de ${tot.length} estaciones; máximo ${tot[0].mm} mm en ${esc(tot[0].s.nom)}.` : 'Sin datos de estaciones para ese día.';
    out.push(`<article class="card"><h3>${fmtDia(d)}</h3><p class="lect">${esc(L[d].texto)}</p><p class="sin">${obs}</p></article>`);
  }
  $('lect-previas').innerHTML = out.join('') || '<p class="sin">Aún no hay lecturas anteriores en este equipo.</p>';
}
function guardarLectura() {
  const L = leerLect(); const t = $('lect-texto').value.trim();
  if (t) L[hoyLima()] = { texto: t, hora: ahoraLima().toISOString().slice(11, 16) }; else delete L[hoyLima()];
  localStorage.setItem(LECT, JSON.stringify(L));
  $('lect-ok').textContent = 'Guardado en este equipo a las ' + ahoraLima().toISOString().slice(11, 16) + '.';
}
function copiarLecturas() {
  const L = leerLect();
  const txt = Object.keys(L).sort().map(d => `${d}\n${L[d].texto}`).join('\n\n');
  navigator.clipboard?.writeText(txt).then(() => { $('lect-ok').textContent = 'Copiado. Puedes pegarlo en Duet o en una nota.'; });
}

// ---------- hoy ----------
async function verHoy() {
  const cont = $('hoy-cards');
  cont.innerHTML = '<p class="sin">Armando el resumen…</p>';
  const hs = horasDesde(estado.ultima_senamhi);
  const viejo = hs != null && hs > 14;
  const dC = ultimoDiaCerrado();
  const [n24, l24, nD, lD] = await Promise.all([lluvia24('norte'), lluvia24('lima'), diaZona('norte', dC), diaZona('lima', dC)]);
  const vz = await Promise.race([vivoZona.norte, Promise.resolve(null)]);
  const c24 = new Map([...n24, ...l24].map(f => [f.s.cod, f.mm]));
  const lista = (arr, n) => arr.length ? `<ol class="top">${arr.slice(0, n).map(f => `<li><span>${esc(f.s.nom)} <span class="sin">${esc(cu(f.s).cuenca)}${c24.has(f.s.cod) ? ` · 24 h: ${c24.get(f.s.cod)}` : ''}</span></span><b style="${colorLluvia(f.x.mm)}">${mmInc(f.x)} mm</b></li>`).join('')}</ol>` : '<p class="sin">Sin datos.</p>';
  const llovN = nD.filter(f => f.x.mm >= 1).length;
  const intN = [...nD].sort((a, b) => (b.mh?.mm ?? -1) - (a.mh?.mm ?? -1))[0];
  const clsD = hs == null ? 'alerta' : hs < 13 ? '' : hs < 25 ? 'aten' : 'alerta';
  $('hoy-titulo').innerHTML = `Lluvia del ${fmtDia(dC)} <span class="sin">${rangoDia(dC)}</span>`;
  const kpisBase = [
    kpi('Norte: llovió en', `${llovN} de ${nD.length}`, 'estaciones con 1 mm o más'),
    kpi('Mayor total del norte', nD[0] ? `${mmInc(nD[0].x)} mm` : 's/d', nD[0] ? esc(nD[0].s.nom) : '', colorLluvia(nD[0]?.x.mm)),
    kpi('Hora más lluviosa del norte', intN?.mh?.mm > 0 ? `${intN.mh.mm} mm/h` : '0 mm/h', intN?.mh?.mm > 0 ? `${esc(intN.s.nom)}, de ${etiqHora0707(intN.mh.i).replace('-', ' a ')} h` : '', colorLluviaH(intN?.mh?.mm)),
    kpi('Mayor total de Lima', lD[0] ? `${mmInc(lD[0].x)} mm` : 's/d', lD[0] ? esc(lD[0].s.nom) : '', colorLluvia(lD[0]?.x.mm)),
  ];
  const kpiDatos = kpi('Datos', hs == null ? 'sin registro' : `hace ${Math.round(hs)} h`, `${vz?.ok ? `En vivo: ${vz.ok} de ${vz.n} del norte, ${vz.hora}` : 'Sin respuesta en vivo; se usa lo guardado'}${viejo ? '. Revisa que la PC esté suspendida y no apagada' : ''}`, '', clsD);
  $('hoy-kpis').innerHTML = kpisBase.join('') + kpiDatos;
  const cards = [];
  cards.push(tarjeta(`Lluvia del ${fmtDia(dC)}, costa norte`, `<p class="sin">${rangoDia(dC)}. Junto a cada estación, «24 h»: lo de las últimas 24 horas corridas hasta ahora.</p>` + lista(nD, 6), ['#norte', 'Ver todas las estaciones del norte']));
  cards.push(tarjeta(`Lluvia del ${fmtDia(dC)}, Lima`, lista(lD, 3), ['#lima', 'Ver Lima']));
  cont.innerHTML = cards.join('') + '<p class="sin">Cargando pronóstico y comparación…</p>';
  const pts = puntosConCoord().filter(p => ['SPME', 'SPUR', '472F6540', 'SPHI', 'SPJC'].includes(p.id));
  const [ens, cv, wpc] = await Promise.all([probEnsamble(pts, 3), paresConv('norte', hoyLima()), getJSON('data/wpc/fxsa21.json')]);
  if (ens) {
    const d = ens[0].porDia.map(x => x.dia);
    const m1 = ens.map(e => ({ e, p: e.porDia[1]?.p10 ?? null })).filter(o => o.p != null).sort((a, b) => b.p - a.p)[0];
    if (m1) $('hoy-kpis').innerHTML = kpisBase.join('') + kpi(`Más de 10 mm el ${fmtDia(d[1])}`, `${m1.p} %`, `${esc(m1.e.p.nom.replace(/ \(.*\)/, ''))}, ensamble ECMWF`, colorProb(m1.p)) + kpiDatos;
    cards.push(tarjeta('Probabilidad de más de 10 mm (ensamble de ECMWF)', `<table class="tabla mini"><tr><th></th>${d.map(x => `<th>${fmtDia(x)}</th>`).join('')}</tr>${ens.map(e => `<tr><td>${esc(e.p.nom.replace(/ \(.*\)/, ''))}</td>${e.porDia.map(x => `<td style="${colorProb(x.p10)}">${x.p10} %</td>`).join('')}</tr>`).join('')}</table>`, ['#modelos', 'Ver pronóstico y tendencia entre corridas']));
  }
  const dif = cv.pares.filter(p => p.nmal).sort((a, b) => b.nmal - a.nmal);
  cards.push(tarjeta('Convencional contra automática (norte)', dif.length ? `<p>${dif.length} de ${cv.pares.length} pares con diferencias en la última semana: ${dif.slice(0, 6).map(p => `${esc(p.c.nom)} (${p.nmal})`).join(', ')}.</p>` : `<p>Los ${cv.pares.length} pares coinciden en los días completos.</p>`, ['#norte', 'Ver la tabla de comparación']));
  if (wpc?.[0]) {
    const txt = wpc[0].texto_es || wpc[0].texto;
    const p1 = txt.split(/\n\s*\n/).find(x => /per[uú]|ecuador|guayaquil/i.test(x)) || txt.split(/\n\s*\n/)[3] || '';
    cards.push(tarjeta('Mesa de Sudamérica de WPC (NOAA)', `<p class="sin">Emitida el ${esc(wpc[0].emision)}. Párrafo sobre Ecuador y Perú${wpc[0].texto_es ? ' (traducido)' : ''}:</p><blockquote>${esc(p1.replace(/\s+/g, ' ').trim())}</blockquote>`, ['#regional', 'Ver la discusión completa y los mapas']));
  }
  cards.push(tarjeta('Avisos oficiales', '<p>Los avisos vigentes son del SENAMHI.</p>', ['https://observatorio.senamhi.gob.pe/avisos/avisos-meteorologicos', 'Abrir avisos del SENAMHI']));
  const L = leerLect()[hoyLima()];
  cards.push(tarjeta('Mi lectura de hoy', L ? `<p class="lect">${esc(L.texto)}</p>` : '<p class="sin">Todavía no escribes tu lectura de hoy.</p>', ['#lectura', L ? 'Editar' : 'Escribirla']));
  cont.innerHTML = cards.join('');
}

// ---------- estaciones en tarjetas para el celular ----------
function tarjetasEma(filas, varEma, ultima) {
  const pp = varEma === 'pp';
  const max = Math.max(1, ...filas.flatMap(f => f.h.filter(x => x != null)));
  let ult = null, html = '', secos = [];
  const cerrar = () => { if (secos.length) html += `<p class="secos"><b>Sin lluvia:</b> ${secos.join(', ')}</p>`; secos = []; };
  for (const f of filas) {
    const c = cu(f.s);
    if (c.cuenca !== ult) { cerrar(); html += `<h4 class="cuenca">${c.cuenca.startsWith('Intercuenca') ? '' : 'Cuenca '}${esc(c.cuenca)}</h4>`; ult = c.cuenca; }
    if (pp && f.tot === 0 && f.completo) { secos.push(esc(f.s.nom)); continue; }
    const barras = f.h.map((x, i) => x == null ? `<i class="${i <= ultima ? 'nd' : 'vac'}"></i>` : pp && x === 0 ? '<i class="vac"></i>'
      : `<i style="height:${Math.max(3, Math.min(100, pp ? 100 * x / max : 100 * (x - 10) / 30))}%;${pp ? colorLluviaH(x) : colorTemp(x)}" title="${pp ? etiqHora0707(i) + ' h' : i + 'h'}: ${x}"></i>`).join('');
    html += `<div class="est"><div class="est-n" data-cod="${esc(f.s.cod)}">${etiq(f.s)}</div><div class="barras">${barras}</div><div class="est-t" style="${pp ? colorLluvia(f.tot) : colorTemp(f.tot)}">${f.tot == null ? '' : f.tot + (pp ? (f.completo ? ' mm' : ' mm*') : ' °C')}</div></div>`;
  }
  cerrar();
  return html;
}
function conGruposCards(filas, fila) {
  let ult = null, html = '';
  for (const f of filas) { const c = cu(f.s); if (c.cuenca !== ult) { html += `<h4 class="cuenca">${c.cuenca.startsWith('Intercuenca') ? '' : 'Cuenca '}${esc(c.cuenca)}</h4>`; ult = c.cuenca; } html += fila(f); }
  return html;
}

function mostrarSub() {
  document.querySelectorAll('#ema-sub button').forEach(x => x.classList.toggle('on', x.dataset.s === subEma));
  for (const s of ['horas', 'est', 'mapa', 'dias', 'conv']) $('ema-' + s).hidden = s !== subEma;
  $('vista-ema').hidden = subEma !== 'horas';
  $('ema-kpis').hidden = subEma === 'est' || subEma === 'conv';
  ponerLeyenda();
  if (subEma === 'dias') alFinal('#dias-wrap .scroll');
  if (subEma === 'conv') alFinal('#ema-conv .scroll');
  if (subEma === 'mapa') verMapa();
  if (subEma === 'est') verEst(zonaActual, $('dia').value || hoyLima());
}
// Mapa de estaciones: círculo por estación, color y tamaño según el total del día (o la máxima, en temperatura).
function verMapa() {
  if (mapaMet === 'dias' && ultFilas && (!ultPeriodo || ultPeriodo.zona !== ultFilas.zona || ultPeriodo.dia !== ultFilas.dia || ultPeriodo.periodo !== periodo)) { datosPeriodo(ultFilas.zona, ultFilas.dia).then(verMapa); return; }
  if (!ultFilas || typeof L === 'undefined') { $('mapa-ley').innerHTML = '<p class="sin">No cargó la librería del mapa.</p>'; return; }
  if (!mapa) {
    mapa = L.map('mapa', { scrollWheelZoom: false });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 13, attribution: '© OpenStreetMap' }).addTo(mapa);
  }
  setTimeout(() => mapa.invalidateSize(), 0);
  if (capaMapa) capaMapa.remove();
  if (mapaMet === 'dias') return mapaDias();
  const pp = varEma === 'pp', col = pp ? colorLluvia : colorTemp;
  const fondo = st => (st.match(/background:([^;]+)/) || [])[1] || '#fff';
  capaMapa = L.layerGroup().addTo(mapa);
  const pts = [];
  for (const f of ultFilas.filas) {
    const s = f.s; if (s.lat == null) continue; pts.push([s.lat, s.lon]);
    const r = pp ? 5 + Math.min(14, Math.sqrt(f.tot || 0) * 1.6) : 8;
    L.circleMarker([s.lat, s.lon], { radius: r, color: '#16202a', weight: 1, dashArray: pp && !f.completo ? '3' : null, fillColor: f.tot ? fondo(col(f.tot)) : '#fff', fillOpacity: .9 })
      .bindTooltip(`<b>${esc(s.nom)}</b><br>${esc(cu(s).cuenca)} · ${cu(s).alt ?? 's/d'} m<br>${f.tot ?? ''} ${pp ? (f.completo ? 'mm' : `mm (incompleto: ${f.n} de 24 h)`) : '°C'}`).addTo(capaMapa);
  }
  for (const f of ultFilas.sinDato) { const s = f.s; if (s.lat == null) continue; pts.push([s.lat, s.lon]);
    L.circleMarker([s.lat, s.lon], { radius: 4, color: '#9aa4ad', weight: 1, fillColor: '#fff', fillOpacity: 1, dashArray: '2' }).bindTooltip(`${esc(s.nom)}: sin dato`).addTo(capaMapa); }
  if (pts.length && !mapa._ajustado?.[ultFilas.zona]) { mapa.fitBounds(pts, { padding: [20, 20] }); mapa._ajustado = { ...(mapa._ajustado || {}), [ultFilas.zona]: 1 }; }
  const top = [...ultFilas.filas].sort((a, b) => (b.tot ?? -99) - (a.tot ?? -99)).slice(0, 12);
  $('mapa-ley').innerHTML = `<h3>${fmtDia(ultFilas.dia)}: ${pp ? `lluvia de ${rangoDia(ultFilas.dia)}` : 'temperatura máxima'}</h3><p class="sin">${pp ? 'Color y tamaño según el total.' : 'Color según la máxima.'} Pasa el dedo o el puntero por un círculo para ver la estación. Gris punteado: sin dato.</p><ol class="top">${top.map(f => `<li><span>${esc(f.s.nom)} <span class="sin">${esc(cu(f.s).cuenca)}</span></span><b style="${col(f.tot)}">${f.tot} ${pp ? (f.completo ? 'mm' : 'mm*') : '°C'}</b></li>`).join('')}</ol>${pp ? '<p class="sin">*: faltan horas; el total es parcial.</p>' : ''}`;
}
// Mapa de días con lluvia en el periodo: tamaño del círculo según el número de días.
function mapaDias() {
  const P = ultPeriodo, pts = [];
  capaMapa = L.layerGroup().addTo(mapa);
  const txtPer = P.periodo === 'anio' ? 'últimos 12 meses' : `últimos ${P.periodo} días`;
  for (const f of P.filas) {
    const s = f.s; if (s.lat == null) continue; pts.push([s.lat, s.lon]);
    const con = f.v.filter(x => x).length, ll = f.v.filter(x => x?.mm > UMBRAL_DIA).length;
    L.circleMarker([s.lat, s.lon], con ? { radius: ll ? 5 + Math.sqrt(ll) * 3.2 : 5, color: '#0b2e5c', weight: 1, fillColor: ll ? '#2166ac' : '#fff', fillOpacity: ll ? .75 : 1 } : { radius: 4, color: '#9aa4ad', weight: 1, fillColor: '#fff', fillOpacity: 1, dashArray: '2' })
      .bindTooltip(`<b>${esc(s.nom)}</b><br>${esc(cu(s).cuenca)}<br>${con ? `${ll} días con más de ${UMBRAL_DIA} mm, de ${con} con dato` : 'sin dato en el periodo'}`).addTo(capaMapa);
  }
  if (pts.length && !mapa._ajustado?.[P.zona]) { mapa.fitBounds(pts, { padding: [20, 20] }); mapa._ajustado = { ...(mapa._ajustado || {}), [P.zona]: 1 }; }
  $('mapa-ley').innerHTML = `<h3>Días con más de ${UMBRAL_DIA} mm, ${txtPer}</h3><p class="sin">Tamaño del círculo: número de días. Blanco: ningún día. Gris punteado: sin dato. El periodo se elige en «Periodo».</p>${ranking(P.filas, 12)}`;
}
// Enlaces: cada grupo plegable; abiertos en la laptop, cerrados en el celular.
function plegarEnlaces() {
  document.querySelectorAll('#v-her h3').forEach(h => {
    const ul = h.nextElementSibling; if (!ul || ul.tagName !== 'UL') return;
    const d = document.createElement('details'); d.className = 'grupo'; d.open = !esCelular();
    d.innerHTML = `<summary>${h.innerHTML}</summary>`; h.replaceWith(d); d.appendChild(ul);
  });
}
// Las notas largas y fijas se pliegan en «Cómo leer esto» para no empujar los datos hacia abajo.
function plegarNotas() {
  document.querySelectorAll('p.nota:not([id])').forEach(p => {
    if (p.textContent.length < 170 || p.closest('.card')) return;
    const d = document.createElement('details'); d.className = 'ayuda';
    d.innerHTML = '<summary>Cómo leer esto</summary>'; p.replaceWith(d); d.appendChild(p);
  });
}

// ---------- navegación ----------
// Cinco grupos arriba; dentro de cada grupo, sus pestañas. Las direcciones de siempre (#lima, #modelos…) siguen valiendo.
const GRUPOS = [
  { nom: 'Hoy', hijos: [['hoy', 'Hoy']] },
  { nom: 'Observado', hijos: [['lima', 'Lima'], ['norte', 'Norte'], ['satelite', 'Satélite'], ['aeropuertos', 'Aeropuertos']] },
  { nom: 'Pronóstico', hijos: [['modelos', 'Modelos'], ['ingredientes', 'Ingredientes'], ['regional', 'Regional (WPC)'], ['global', 'Global']] },
  { nom: 'Verificación', hijos: [['verificacion', 'Verificación']] },
  { nom: 'Más', hijos: [['lectura', 'Mi lectura'], ['herramientas', 'Enlaces']] },
];
const ultimaDeGrupo = {};
function pintarNav(h) {
  const g = GRUPOS.find(x => x.hijos.some(([id]) => id === h)) || GRUPOS[0];
  ultimaDeGrupo[g.nom] = h;
  $('nav').innerHTML = GRUPOS.map(x => `<a href="#${ultimaDeGrupo[x.nom] || x.hijos[0][0]}" class="${x === g ? 'on' : ''}">${x.nom}</a>`).join('');
  $('subnav').innerHTML = g.hijos.length > 1 ? g.hijos.map(([id, nom]) => `<a href="#${id}" class="${id === h ? 'on' : ''}">${nom}</a>`).join('') : '';
  $('subnav').hidden = g.hijos.length < 2;
  document.querySelector('#nav a.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  document.querySelector('#subnav a.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
function ruta() {
  const [h, sub] = (location.hash.slice(1) || 'hoy').split('/');
  if (sub && ['horas', 'est', 'mapa', 'dias', 'conv'].includes(sub)) { subEma = sub; mostrarSub(); }
  pintarNav(h);
  for (const s of ['v-hoy', 'v-glo', 'v-reg', 'v-ema', 'v-aero', 'v-ingr', 'v-mod', 'v-verif', 'v-sat', 'v-lect', 'v-her']) $(s).hidden = true;
  graficos.length = 0;
  if (h === 'lima' || h === 'norte') { $('v-ema').hidden = false; verEma(h); }
  else if (h === 'hoy') { $('v-hoy').hidden = false; verHoy(); }
  else if (h === 'global') { $('v-glo').hidden = false; const t = Math.floor(Date.now() / 3600e3); document.querySelectorAll('#v-glo img[data-src]').forEach(im => { im.src = im.dataset.src + '?t=' + t; }); }
  else if (h === 'regional') { $('v-reg').hidden = false; verRegional(); }
  else if (h === 'aeropuertos') { $('v-aero').hidden = false; verAero(); }
  else if (h === 'ingredientes') { $('v-ingr').hidden = false; verIngr(); }
  else if (h === 'modelos') { $('v-mod').hidden = false; verProb(); verModelos(); }
  else if (h === 'verificacion') { $('v-verif').hidden = false; verVerif(); }
  else if (h === 'lectura') { $('v-lect').hidden = false; verLectura(); }
  else if (h === 'herramientas') { $('v-her').hidden = false; }
  else if (h === 'satelite') { $('v-sat').hidden = false; verSat(+($('sat-sel').dataset.i || 0)); }
  scrollTo(0, 0);
}

async function inicio() {
  [estado, estaciones] = await Promise.all([getJSON('data/estado.json'), getJSON('data/estaciones.json')]);
  if (!estado) { $('estado').textContent = 'No se pudo leer data/estado.json.'; return; }
  estaciones = estaciones || [];
  cuencas = (await getJSON('data/cuencas.json')) || {};
  conv = (await getJSON('data/convencionales.json')) || {};
  const f = estado.fuentes || {};
  const hsE = horasDesde(estado.ultima_senamhi), clsE = hsE == null ? 'alerta' : hsE < 13 ? 'ok' : hsE < 25 ? 'aten' : 'alerta';
  $('estado').innerHTML = `<span class="pill ${clsE}" title="Último historial de estaciones guardado desde la PC (06:30 y 18:30). Verde: menos de 13 h; ámbar: menos de 25 h; rojo: más.">Estaciones ${esc((estado.ultima_senamhi || '?').slice(5).replace('-', '/'))}</span> METAR y WPC ${esc((estado.corrida || '?').slice(11))} · hora de Lima`;
  const dias = [...new Set([hoyLima(), sumarDia(hoyLima(), -1), ...(estado.dias_ema || [])])].sort().reverse();
  $('dia').innerHTML = dias.map(d => `<option value="${d}">${fmtDia(d)}${d === hoyLima() ? ' (hoy)' : ''}</option>`).join('');
  const diasM = [...new Set([hoyLima(), ...(estado.dias_metar || [])])].sort().reverse();
  $('dia-aero').innerHTML = diasM.map(d => `<option value="${d}">${fmtDia(d)}${d === hoyLima() ? ' (hoy)' : ''}</option>`).join('');
  $('aero').innerHTML = Object.entries(estado.aeropuertos).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  $('punto').innerHTML = PUNTOS.map(p => `<option value="${p.id}">${esc(p.nom)}</option>`).join('');
  $('variable').innerHTML = VARS.map(v => `<option value="${v.v}">${esc(v.nom)}</option>`).join('');
  $('sat-sel').innerHTML = SAT.map((s, i) => `<button data-i="${i}">${esc(s[1].split(',')[0])} ${s[0].startsWith('nsa') ? 'norte' : 'sur'}</button>`).join('');
  $('dia').addEventListener('change', () => verEma(zonaActual));
  $('dia-aero').addEventListener('change', verAero);
  $('aero').addEventListener('change', verAero);
  $('punto').addEventListener('change', verModelos);
  $('variable').addEventListener('change', verModelos);
  $('var-ema').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; varEma = b.dataset.v; document.querySelectorAll('#var-ema button').forEach(x => x.classList.toggle('on', x === b)); verEma(zonaActual); });
  $('sat-sel').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('sat-sel').dataset.i = b.dataset.i; verSat(+b.dataset.i); });
  $('vista-ema').addEventListener('click', () => { const t = !$('tarjetas-ema').hidden; vistaEma = t ? 'matriz' : 'tarjetas'; verEma(zonaActual); });
  $('ingr-punto').addEventListener('change', verIngr);
  $('est-sel').addEventListener('change', () => { estSel = $('est-sel').value; estElegida = true; verEst(zonaActual, $('dia').value || hoyLima()); });
  $('est-frec').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; frecEst = b.dataset.f; verEst(zonaActual, $('dia').value || hoyLima()); });
  $('matriz').addEventListener('click', e => { const td = e.target.closest('td.name[data-cod]'); if (!td) return; estSel = td.dataset.cod; estElegida = true; subEma = 'est'; history.replaceState(null, '', `#${zonaActual}/est`); mostrarSub(); $('ema-titulo').scrollIntoView({ behavior: 'smooth' }); });
  $('verif-dia').innerHTML = [0, 1, 2, 3, 4, 5, 6].map(n => sumarDia(ultimoDiaCerrado(), -n)).filter(d => (estado.dias_ema || []).includes(d)).map(d => `<option value="${d}">${fmtDia(d)}</option>`).join('');
  $('verif-zona').addEventListener('change', verVerif);
  $('verif-dia').addEventListener('change', verVerif);
  $('wpc-sel').addEventListener('change', verRegional);
  $('lect-guardar').addEventListener('click', () => { guardarLectura(); verLectura(); });
  $('lect-copiar').addEventListener('click', copiarLecturas);
  $('ema-sub').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; subEma = b.dataset.s; history.replaceState(null, '', `#${zonaActual}/${subEma}`); mostrarSub(); });
  $('per-sel').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; periodo = b.dataset.p === 'anio' ? 'anio' : +b.dataset.p; document.querySelectorAll('#per-sel button').forEach(x => x.classList.toggle('on', x === b)); if (periodo !== 7 && !soloLluvia) { soloLluvia = true; $('solo-lluvia').checked = true; } verDias(zonaActual, $('dia').value || hoyLima()); });
  $('solo-lluvia').addEventListener('change', () => { soloLluvia = $('solo-lluvia').checked; verDias(zonaActual, $('dia').value || hoyLima()); });
  $('mapa-met').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; mapaMet = b.dataset.m; document.querySelectorAll('#mapa-met button').forEach(x => x.classList.toggle('on', x === b)); verMapa(); });
  $('per-rk').addEventListener('click', e => { const t = e.target.closest('[data-cod]'); if (t) abrirEst(t.dataset.cod); });
  $('conv-modo').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; convModo = b.dataset.m; document.querySelectorAll('#conv-modo button').forEach(x => x.classList.toggle('on', x === b)); verConv(zonaActual, $('dia').value || hoyLima()); });
  const abrirEst = cod => { estSel = cod; estElegida = true; subEma = 'est'; history.replaceState(null, '', `#${zonaActual}/est`); mostrarSub(); $('ema-titulo').scrollIntoView({ behavior: 'smooth' }); };
  $('tarjetas-ema').addEventListener('click', e => { const t = e.target.closest('[data-cod]'); if (t) abrirEst(t.dataset.cod); });
  $('dias-wrap').addEventListener('click', e => { const t = e.target.closest('td.name[data-cod]'); if (t) abrirEst(t.dataset.cod); });
  plegarEnlaces();
  $('wpc-idioma').addEventListener('click', () => { wpcIngles = !wpcIngles; verRegional(); });
  plegarNotas();
  addEventListener('hashchange', ruta);
  ruta();
}
inicio();
}
