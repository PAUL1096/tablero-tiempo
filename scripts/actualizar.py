"""Actualiza los datos del tablero. Corre cada hora en GitHub Actions.

Fuentes, todas públicas:
- SENAMHI, mapa de estaciones: lista de estaciones automáticas con coordenadas.
- SENAMHI, gráfico público por estación (map_red_graf.php): últimas 24 h de
  temperatura y precipitación (cada 10 min o cada hora, según la estación).
- aviationweather.gov: METAR de los aeropuertos.

Escribe:
- data/estaciones.json            estaciones elegidas (Lima y costa norte)
- data/ema/AAAA-MM-DD.json        por estación, 144 casillas de 10 min (t, pp)
- data/metar/AAAA-MM-DD.json      METAR del día por aeropuerto
- data/estado.json                hora de la corrida y resultado por fuente

Solo biblioteca estándar.
"""
import json, re, time, urllib.request, urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
DATA = RAIZ / "data"
LIMA_TZ = timezone(timedelta(hours=-5))
UA = {"User-Agent": "tablero-tiempo (GitHub Actions; datos publicos)"}
MAPA = "https://www.senamhi.gob.pe/mapas/mapa-estaciones-2/"
GRAF = MAPA + "map_red_graf.php?cod={cod}&estado=AUTOMATICA&tipo_esta=M&cate={cate}&cod_old="
AEROPUERTOS = {
    "SPJC": "Lima (Callao)", "SPYL": "Talara", "SPUR": "Piura",
    "SPME": "Tumbes", "SPHI": "Chiclayo", "SPRU": "Trujillo",
}
ZONAS = {
    # nombre: (lat_min, lat_max, lon_min, lon_max)
    "lima": (-12.55, -11.55, -77.30, -76.60),
    "norte": (-8.30, -3.30, -81.40, -79.30),
}


def bajar(url, timeout=20):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        b = r.read()
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        return b.decode("cp1252", errors="replace")


def leer_json(p, defecto):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return defecto


def escribir_json(p, obj):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def zona_de(lat, lon):
    for z, (a, b, c, d) in ZONAS.items():
        if a <= lat <= b and c <= lon <= d:
            return z
    return None


EXTRA = [
    {"cod": "105134", "nom": "Piura", "cate": "EMA", "lat": -5.19323, "lon": -80.62098, "zona": "norte"},
    {"cod": "112208", "nom": "Santa Anita", "cate": "EMA", "lat": -12.04302, "lon": -76.97144, "zona": "lima"},
]


def estaciones():
    html = bajar(MAPA)
    est = []
    for m in re.finditer(r"\{[^{}]*\"estado\": *\"AUTOMATICA\"[^{}]*\}", html):
        try:
            s = json.loads(m.group(0))
        except ValueError:
            continue
        # Meteorologicas automaticas y tambien hidrologicas automaticas: muchas EHA publican
        # lluvia horaria en el mismo grafico cuando se piden con tipo_esta=M.
        ok_m = s.get("ico") == "M" and s.get("cate") in ("EMA", "EAMA")
        ok_h = s.get("ico") == "H" and s.get("cate") in ("EHA", "EHMA")
        if not (ok_m or ok_h):
            continue
        z = zona_de(float(s["lat"]), float(s["lon"]))
        if z:
            est.append({"cod": s["cod"], "nom": s["nom"].title(), "cate": s["cate"],
                        "lat": s["lat"], "lon": s["lon"], "zona": z})
    # Estaciones automaticas que SENAMHI no muestra en el mapa publico, pero cuyo grafico si responde.
    ya = {s["cod"] for s in est}
    for s in EXTRA:
        if s["cod"] not in ya:
            est.append(dict(s))
    est.sort(key=lambda s: (s["zona"], s["nom"]))
    return est


def serie(html, etiqueta):
    """Devuelve la lista 'data' de la serie cuyo nombre empieza con etiqueta."""
    i = html.find("name: '" + etiqueta)
    if i < 0:
        i = html.find('name: "' + etiqueta)
    if i < 0:
        return None
    m = re.search(r"data\s*:\s*\[([^\]]*)\]", html[i:])
    if not m:
        return None
    return [None if x.strip() in ("null", "") else float(x) for x in m.group(1).split(",")]


def grafico(cod, cate, ahora):
    html = bajar(GRAF.format(cod=urllib.parse.quote(cod), cate=cate))
    m = re.search(r"categories\s*:\s*\[([^\]]*)\]", html)
    if not m:
        return {}
    cats = [c.strip().strip("'\"") for c in m.group(1).split(",") if c.strip()]
    pp = serie(html, "Precipitaci") or []
    t = serie(html, "Temperatura") or []
    salida = {}  # dia -> {"pp":[144], "t":[144]}
    for k, c in enumerate(cats):
        mm = re.match(r"(\d{2})/(\d{2}) (\d{2}):(\d{2})", c)
        if not mm:
            continue
        d, mes, h, mi = map(int, mm.groups())
        anio = ahora.year - (1 if mes > ahora.month else 0)
        if mi % 10:
            continue
        dia = f"{anio:04d}-{mes:02d}-{d:02d}"
        slot = h * 6 + mi // 10
        reg = salida.setdefault(dia, {"pp": [None] * 144, "t": [None] * 144})
        if k < len(pp) and pp[k] is not None:
            reg["pp"][slot] = pp[k]
        if k < len(t) and t[k] is not None:
            reg["t"][slot] = t[k]
    return salida


def fusionar(viejo, nuevo):
    for var in ("pp", "t"):
        a = viejo.setdefault(var, [None] * 144)
        for i, v in enumerate(nuevo.get(var, [])):
            if v is not None:
                a[i] = v
    return viejo


def metar(ahora):
    ids = ",".join(AEROPUERTOS)
    obs = json.loads(bajar(f"https://aviationweather.gov/api/data/metar?ids={ids}&format=json&hours=3"))
    por_dia = {}
    for o in obs:
        tl = datetime.fromtimestamp(o["obsTime"], LIMA_TZ)
        dia = tl.strftime("%Y-%m-%d")
        reg = {k: o.get(k) for k in ("temp", "dewp", "wdir", "wspd", "wgst", "altim", "visib", "wxString", "rawOb", "cover")}
        reg["hora"] = tl.strftime("%H:%M")
        por_dia.setdefault(dia, {}).setdefault(o["icaoId"], {})[reg["hora"]] = reg
    return por_dia


def main():
    ahora = datetime.now(LIMA_TZ)
    estado = {"corrida": ahora.strftime("%Y-%m-%d %H:%M"), "fuentes": {}}

    p_est = DATA / "estaciones.json"
    try:
        est = estaciones()
        if est:
            escribir_json(p_est, est)
        estado["fuentes"]["lista_estaciones"] = f"ok ({len(est)})"
    except Exception as e:
        est = leer_json(p_est, [])
        estado["fuentes"]["lista_estaciones"] = f"error: {e.__class__.__name__}; se usa la lista guardada ({len(est)})"

    ok = fallas = seguidas = 0
    cache = {}
    for s in est:
        if seguidas >= 3:
            fallas += 1
            continue
        try:
            for dia, reg in grafico(s["cod"], s["cate"], ahora).items():
                if dia not in cache:
                    cache[dia] = leer_json(DATA / "ema" / f"{dia}.json", {})
                cache[dia][s["cod"]] = fusionar(cache[dia].get(s["cod"], {}), reg)
            ok += 1
            seguidas = 0
        except Exception as e:
            fallas += 1
            seguidas += 1
            print("falla", s["cod"], e.__class__.__name__, flush=True)
        time.sleep(0.8)
    for dia, obj in cache.items():
        escribir_json(DATA / "ema" / f"{dia}.json", obj)
    estado["fuentes"]["ema_senamhi"] = f"{ok} estaciones leídas, {fallas} con error" + (" (se cortó tras 3 fallas seguidas)" if seguidas >= 3 else "")

    try:
        for dia, por_id in metar(ahora).items():
            p = DATA / "metar" / f"{dia}.json"
            viejo = leer_json(p, {})
            for icao, horas in por_id.items():
                viejo.setdefault(icao, {}).update(horas)
            escribir_json(p, viejo)
        estado["fuentes"]["metar"] = "ok"
    except Exception as e:
        estado["fuentes"]["metar"] = f"error: {e.__class__.__name__}"

    dias = sorted(p.stem for p in (DATA / "ema").glob("*.json"))
    estado["dias_ema"] = dias
    estado["dias_metar"] = sorted(p.stem for p in (DATA / "metar").glob("*.json"))
    estado["aeropuertos"] = AEROPUERTOS
    escribir_json(DATA / "estado.json", estado)
    print(json.dumps(estado, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
