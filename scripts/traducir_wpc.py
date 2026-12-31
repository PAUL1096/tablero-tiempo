"""Traduce al español la discusión FXSA21 de WPC guardada en data/wpc/fxsa21.json.

Corre solo en la PC (lo llama el lanzador de la tarea programada), porque usa Claude Code
en modo no interactivo. Traduce solo las discusiones que aún no tienen "texto_es".
"""
import json, shutil, subprocess, sys
from pathlib import Path

P = Path(__file__).resolve().parent.parent / "data" / "wpc" / "fxsa21.json"
INSTRUCCION = """Traduce al español de Perú este boletín de pronóstico de la Mesa de Sudamérica de WPC (NOAA).
Reglas:
- Español claro y directo, para meteorólogos peruanos que lo leen en el celular. Frases cortas.
- Usa los términos técnicos de uso común en español y nada más: vaguada, dorsal, convergencia en niveles bajos,
  divergencia en altura, chorro de niveles bajos, agua precipitable, ZCIT, ZCAS, onda tropical, cizalla,
  advección de humedad, "niveles bajos/medios/altos". No inventes términos ni dejes palabras en inglés.
- Convierte las cantidades al formato peruano (coma decimal no; usa punto) y conserva mm. Conserva nombres propios.
- Conserva la estructura: un párrafo por párrafo del original. No agregues comentarios, títulos ni notas.
- Omite la línea del servidor de datos GFS y las firmas finales del pronosticador.
Devuelve solo la traducción."""


def traducir(texto):
    exe = shutil.which("claude")
    if not exe:
        return None
    r = subprocess.run([exe, "-p", INSTRUCCION, "--model", "sonnet"], input=texto, capture_output=True,
                       text=True, encoding="utf-8", timeout=300)
    out = (r.stdout or "").strip()
    return out if r.returncode == 0 and len(out) > 200 else None


def main():
    hist = json.loads(P.read_text(encoding="utf-8")) if P.exists() else []
    hechos = 0
    for h in hist[:3]:
        if h.get("texto_es"):
            continue
        es = traducir(h["texto"])
        if es:
            h["texto_es"] = es
            hechos += 1
    if hechos:
        P.write_text(json.dumps(hist, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"traducidas: {hechos}")


if __name__ == "__main__":
    sys.exit(main())
