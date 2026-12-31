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
function colorLluvia(x) {
  if (x == null) return '';
  if (x === 0) return 'background:#fff;color:#9aa4ae';
  const pasos = [[0.5,'#c6dbef','#16202a'],[1,'#9ecae1','#16202a'],[2,'#6baed6','#16202a'],[5,'#3182bd','#fff'],[10,'#08519c','#fff'],[20,'#08306b','#fff'],[1e9,'#5b1a8a','#fff']];
  for (const [lim, bg, fg] of pasos) if (x < lim) return `background:${bg};color:${fg}`;
}
function colorTemp(x) {
  if (x == null) return '';
  const t = Math.max(0, Math.min(1, (x - 14) / 20));
  const r = Math.round(255 * Math.min(1, 0.2 + t * 1.2)), g = Math.round(255 * (1 - Math.abs(t - 0.45) * 1.3)), b = Math.round(255 * Math.max(0, 1 - t * 1.6));
  return `background:rgb(${r},${Math.max(60, g)},${b});color:${t > 0.75 ? '#fff' : '#16202a'}`;
}

let zonaActual = 'lima', varEma = 'pp';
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
  const [reg, regSig] = await Promise.all([emaDia(dia), emaDia(sumarDia(dia, 1))]);
  const lista = estaciones.filter(s => s.zona === zona);
  const filas = lista.map(s => {
    const h = horaria(reg?.[s.cod], regSig?.[s.cod], varEma);
    const vals = h.filter(x => x != null);
    const tot = varEma === 'pp' ? (vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) * 10) / 10 : null) : (vals.length ? Math.max(...vals) : null);
    return { s, h, tot, n: vals.length };
  });
  const conDato = filas.filter(f => f.n), sinDato = filas.filter(f => !f.n);
  const zonaTxt = zona === 'lima' ? 'Lima' : 'la costa norte (Tumbes, Piura, Lambayeque)';
  let ultima = -1; for (const f of conDato) f.h.forEach((x, i) => { if (x != null) ultima = Math.max(ultima, i); });
  if (!conDato.length) {
    $('ema-titulo').textContent = `${fmtDia(dia)}: todavía no hay horas completas con dato en ${zonaTxt}`;
  } else if (varEma === 'pp') {
    conDato.sort((a, b) => (b.tot ?? 0) - (a.tot ?? 0));
    const llov = conDato.filter(f => f.tot > 0);
    const max = llov[0];
    $('ema-titulo').textContent = llov.length
      ? `${fmtDia(dia)}: llovió en ${llov.length} de ${conDato.length} estaciones de ${zonaTxt}; el mayor total, ${max.tot} mm en ${max.s.nom}`
      : `${fmtDia(dia)}: ninguna de las ${conDato.length} estaciones con dato de ${zonaTxt} registró lluvia`;
  } else {
    conDato.sort((a, b) => (b.tot ?? -99) - (a.tot ?? -99));
    $('ema-titulo').textContent = conDato.length ? `${fmtDia(dia)}: temperatura por hora en ${zonaTxt}; la máxima, ${conDato[0].tot} °C en ${conDato[0].s.nom}` : 'Sin datos de temperatura';
  }
  const vz = vivoZona[zona] ? await Promise.race([vivoZona[zona], Promise.resolve(null)]) : null;
  const vtxt = vz ? (vz.ok ? `En vivo desde SENAMHI a las ${vz.hora}: ${vz.ok} de ${vz.n} estaciones respondieron.` : 'SENAMHI no respondió desde esta conexión (solo responde desde el Perú); se muestra lo último guardado.') : 'Consultando SENAMHI en vivo…';
  $('ema-nota').textContent = (ultima >= 0 ? `Datos hasta la hora ${ultima + 1}:00 del ${fmtDia(dia)} (hora de Lima). ` : '') + vtxt;
  if (!vivoZona[zona]) cargarVivo(zona).then(() => { if (zonaActual === zona && !$('v-ema').hidden) verEma(zona); });
  const head = `<tr><th class="name"></th>${Array.from({ length: 24 }, (_, h) => `<th>${varEma === 'pp' ? h + '-' + (h + 1) : h + 'h'}</th>`).join('')}<th>${varEma === 'pp' ? 'Total' : 'Máx.'}</th></tr>`;
  const col = varEma === 'pp' ? colorLluvia : colorTemp;
  conDato.sort(porCuenca);
  const fila = f => `<tr><td class="name">${etiq(f.s)}</td>${f.h.map((x, i) => x == null ? `<td class="${i <= ultima ? 'nd' : ''}"></td>` : `<td style="${col(x)}">${x}</td>`).join('')}<td class="tot">${f.tot == null ? '' : f.tot + (varEma === 'pp' ? ' mm' : ' °C')}</td></tr>`;
  $('matriz').innerHTML = head + conGrupos(conDato, fila, 25);
  $('sinlluvia').innerHTML = sinDato.length ? `<p class="sin">Sin dato de ${varEma === 'pp' ? 'lluvia' : 'temperatura'} en el gráfico público ese día: ${sinDato.map(f => esc(f.s.nom)).join(', ')}.</p>` : '';
  await verDias(zona, dia);
  await verConv(zona, dia);
}
async function verDias(zona, dia) {
  const dias = Array.from({ length: 7 }, (_, i) => sumarDia(dia, i - 6));
  const regs = await Promise.all(dias.map(d => emaDia(d)));
  const lista = estaciones.filter(s => s.zona === zona);
  const filas = lista.map(s => ({ s, v: dias.map((d, i) => { const pp = regs[i]?.[s.cod]?.pp; if (!pp) return null; const x = pp.filter(v => v != null); return x.length ? Math.round(x.reduce((a, b) => a + b, 0) * 10) / 10 : null; }) }))
    .filter(f => f.v.some(x => x != null));
  filas.sort(porCuenca);
  $('tabla-dias').innerHTML = `<tr><th class="name"></th>${dias.map(d => `<th>${fmtDia(d)}</th>`).join('')}</tr>` +
    (filas.length ? conGrupos(filas, f => `<tr><td class="name">${etiq(f.s)}</td>${f.v.map(x => x == null ? '<td class="nd"></td>' : `<td style="${colorLluvia(x)}">${x}</td>`).join('')}</tr>`, 7) : `<tr><td class="name">El archivo empieza a acumular días desde el 28/12/2026.</td></tr>`);
}

// ---------- convencional contra automática ----------
function km(a, b) { const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos((a.lat + b.lat) / 2 * r), y = (b.lat - a.lat) * r; return 6371 * Math.hypot(x, y); }
// Lluvia de la automática de 07 h del día D a 07 h del día D+1, como la convencional.
function auto0707(regD, regS) {
  const a = regD?.pp, b = regS?.pp; if (!a || !b) return null;
  const v = [...a.slice(43), ...b.slice(0, 43)];
  const n = v.filter(x => x != null).length; if (!n) return null;
  const diezMin = [...a, ...b].some((x, i) => x != null && i % 6 !== 0);
  const esperado = diezMin ? 144 : 24;
  return { mm: Math.round(v.reduce((s, x) => s + (x || 0), 0) * 10) / 10, completo: n >= 0.9 * esperado };
}
const difiere = (c, a) => Math.abs(c - a) > Math.max(1, 0.15 * Math.max(c, a));
async function verConv(zona, dia) {
  const dias = Array.from({ length: 7 }, (_, i) => sumarDia(dia, i - 7));
  const regs = await Promise.all([...dias, sumarDia(dia, 0)].map(d => emaDia(d)));
  const autos = estaciones.filter(s => s.zona === zona);
  const pares = [];
  for (const [cod, c] of Object.entries(conv)) {
    if (c.zona !== zona) continue;
    let mejor = null, dmin = 3;
    for (const s of autos) { const d = km(c, s); if (d < dmin) { dmin = d; mejor = s; } }
    if (!mejor) continue;
    const celdas = dias.map((d, i) => {
      const cv = c.pp?.[d]; const au = auto0707(regs[i]?.[mejor.cod], regs[i + 1]?.[mejor.cod]);
      return { cv, au, mal: cv != null && au && au.completo ? difiere(cv, au.mm) : false };
    });
    if (!celdas.some(x => x.cv != null)) continue;
    pares.push({ s: mejor, c, d: dmin, celdas, nmal: celdas.filter(x => x.mal).length });
  }
  pares.sort(porCuenca);
  const conDif = pares.filter(p => p.nmal);
  $('conv-resumen').textContent = !pares.length ? 'No hay convencionales con dato cerca de una automática en esta zona.'
    : conDif.length ? `De ${pares.length} pares, ${conDif.length} muestran diferencias de más de 1 mm y de más del 15 %: ${conDif.sort((a, b) => b.nmal - a.nmal).map(p => `${p.c.nom} (${p.nmal} ${p.nmal === 1 ? 'día' : 'días'})`).join(', ')}.`
    : `Los ${pares.length} pares coinciden en los días con dato completo.`;
  pares.sort(porCuenca);
  const celda = x => x.cv == null && !x.au ? '<td class="nd"></td>'
    : `<td class="${x.mal ? 'mal' : ''}" title="convencional / automática">${x.cv ?? '–'}<br><span class="sin">${x.au ? x.au.mm + (x.au.completo ? '' : '*') : '–'}</span></td>`;
  $('tabla-conv').innerHTML = `<tr><th class="name"></th>${dias.map(d => `<th>${fmtDia(d)}</th>`).join('')}</tr>` +
    conGrupos(pares, p => `<tr><td class="name">${esc(p.c.nom)} <span class="alt">${p.c.cate} · ${p.d < 0.1 ? 'mismo sitio' : p.d.toFixed(1) + ' km'} de ${esc(p.s.nom)}</span></td>${p.celdas.map(celda).join('')}</tr>`, 7);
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
  $('tabla-metar').innerHTML = `<tr><th>Aeropuerto</th><th>Hora</th><th>T (°C)</th><th>Td (°C)</th><th>HR (%)</th><th>Viento</th><th>Presión (hPa)</th><th>Tiempo presente</th></tr>` +
    filas.map(({ id, o }) => o ? `<tr><td>${esc(aer[id])} <span class="sin">${id}</span></td><td>${esc(o.hora)}</td><td>${o.temp ?? ''}</td><td>${o.dewp ?? ''}</td><td>${hr(o.temp, o.dewp) ?? ''}</td><td>${o.wdir ?? ''}° ${o.wspd ?? ''} kt${o.wgst ? ' (ráf. ' + o.wgst + ')' : ''}</td><td>${o.altim ?? ''}</td><td>${esc(o.wxString || '')}</td></tr>` : `<tr><td>${esc(aer[id])}</td><td colspan="7" class="sin">sin METAR ese día</td></tr>`).join('');
  const id = $('aero').value || 'SPJC';
  const horas = m[id] || {};
  const ks = Object.keys(horas).sort();
  const base = Date.parse(dia + 'T00:00:00-05:00') / 1000;
  const xs = ks.map(k => base + (+k.slice(0, 2)) * 3600 + (+k.slice(3, 5)) * 60);
  const T = ks.map(k => horas[k].temp), Td = ks.map(k => horas[k].dewp), H = ks.map(k => hr(horas[k].temp, horas[k].dewp)), W = ks.map(k => horas[k].wspd);
  $('g-aero').innerHTML = '';
  grafico($('g-aero'), 'Temperatura y punto de rocío (°C)', [xs, T, Td], [{ label: 'T', stroke: '#c0392b' }, { label: 'Td', stroke: '#1f6fb5' }]);
  grafico($('g-aero'), 'Humedad relativa (%)', [xs, H], [{ label: 'HR', stroke: '#0b2e5c' }]);
  grafico($('g-aero'), 'Viento (kt)', [xs, W], [{ label: 'Viento', stroke: '#2e7d32' }]);
  $('raw-metar').textContent = ks.map(k => horas[k].rawOb).join('\n');
}

// ---------- gráficos ----------
const graficos = [];
function grafico(cont, titulo, data, series, extra = {}) {
  const d = document.createElement('div'); d.className = 'g';
  d.innerHTML = `<div class="tit">${esc(titulo)}</div>`; cont.appendChild(d);
  const w = Math.max(300, cont.clientWidth || 800);
  const opts = {
    width: w, height: extra.height || 240,
    scales: { x: { time: true } },
    series: [{ label: 'Hora', value: (u, v) => v == null ? '' : new Date((v - 5 * 3600) * 1000).toISOString().slice(5, 16).replace('T', ' ') }, ...series.map(s => ({ width: 2, spanGaps: false, ...s }))],
    axes: [{ space: 70, incrs: [3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400], values: (u, ts) => ts.map(t => { const x = new Date((t - 5 * 3600) * 1000); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')} ${String(x.getUTCHours()).padStart(2, '0')}h`; }) }, {}],
    hooks: extra.hooks || {},
  };
  if (typeof uPlot === 'undefined') { d.insertAdjacentHTML('beforeend', '<p class="sin">No cargó la librería de gráficos.</p>'); return; }
  const u = new uPlot(opts, data, d); graficos.push([u, cont]);
}
let rto; addEventListener('resize', () => { clearTimeout(rto); rto = setTimeout(() => graficos.forEach(([u, c]) => u.setSize({ width: Math.max(300, c.clientWidth), height: u.height })), 200); });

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

// ---------- navegación ----------
function ruta() {
  const h = location.hash.slice(1) || 'lima';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + h));
  for (const s of ['v-ema', 'v-aero', 'v-mod', 'v-sat', 'v-her']) $(s).hidden = true;
  graficos.length = 0;
  if (h === 'lima' || h === 'norte') { $('v-ema').hidden = false; verEma(h); }
  else if (h === 'aeropuertos') { $('v-aero').hidden = false; verAero(); }
  else if (h === 'modelos') { $('v-mod').hidden = false; verModelos(); }
  else if (h === 'herramientas') { $('v-her').hidden = false; }
  else if (h === 'satelite') { $('v-sat').hidden = false; verSat(+($('sat-sel').dataset.i || 0)); }
}

async function inicio() {
  [estado, estaciones] = await Promise.all([getJSON('data/estado.json'), getJSON('data/estaciones.json')]);
  if (!estado) { $('estado').textContent = 'No se pudo leer data/estado.json.'; return; }
  estaciones = estaciones || [];
  cuencas = (await getJSON('data/cuencas.json')) || {};
  conv = (await getJSON('data/convencionales.json')) || {};
  const f = estado.fuentes || {};
  $('estado').textContent = `Datos actualizados el ${estado.corrida} (hora de Lima). Estaciones SENAMHI: ${f.ema_senamhi || '?'}. METAR: ${f.metar || '?'}.`;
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
  addEventListener('hashchange', ruta);
  ruta();
}
inicio();
}
