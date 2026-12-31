"""Sube a GitHub los datos guardados en la PC sin chocar con las corridas horarias de GitHub Actions.

Las dos escriben los mismos archivos JSON (estado, METAR, discusión del WPC). Si GitHub subió algo
mientras la PC trabajaba, git no puede mezclar los JSON por sí solo. Aquí se mezclan por contenido:
- diccionarios: se unen; si una misma clave difiere, gana la PC (su corrida es la más nueva);
- discusión del WPC: se unen por fecha de emisión, conservando la traducción si alguna la tiene.
Reintenta hasta 3 veces. Nunca fuerza el envío ni borra historia.
"""
import json, subprocess, sys
from datetime import datetime

def git(*a, check=True):
    r = subprocess.run(["git", *a], capture_output=True, text=True, encoding="utf-8")
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(a)}: {r.stderr.strip()}")
    return r

def unir(remoto, pc):
    if isinstance(remoto, dict) and isinstance(pc, dict):
        out = dict(remoto)
        for k, v in pc.items():
            out[k] = unir(remoto[k], v) if k in remoto else v
        return out
    if isinstance(remoto, list) and isinstance(pc, list) and all(isinstance(x, dict) and "emision" in x for x in remoto + pc):
        por = {}
        for x in remoto + pc:
            y = por.setdefault(x["emision"], dict(x))
            if x.get("texto_es") and not y.get("texto_es"):
                y["texto_es"] = x["texto_es"]
        def fecha(e):
            try:
                return datetime.strptime(e, "%d %B %Y %H%M UTC")
            except ValueError:
                return datetime.min
        return sorted(por.values(), key=lambda x: fecha(x["emision"]), reverse=True)[:30]
    return pc

def resolver():
    """Mezcla cada archivo en conflicto del paso de rebase en curso. Devuelve False si no pudo."""
    archivos = git("diff", "--name-only", "--diff-filter=U").stdout.split()
    for f in archivos:
        if not f.endswith(".json"):
            return False
        # En un rebase, :2 es lo que ya está en GitHub y :3 es el commit de la PC que se reaplica.
        remoto = json.loads(git("show", f":2:{f}").stdout)
        pc = json.loads(git("show", f":3:{f}").stdout)
        with open(f, "w", encoding="utf-8") as fh:
            fh.write(json.dumps(unir(remoto, pc), ensure_ascii=False, separators=(",", ":")))
        git("add", f)
        print("mezclado", f)
    return True

def main():
    for intento in range(3):
        if git("push", check=False).returncode == 0:
            print("subido")
            return 0
        git("fetch", "origin")
        r = git("rebase", "origin/main", check=False)
        while r.returncode:
            if not resolver():
                git("rebase", "--abort", check=False)
                print("conflicto en un archivo que no es JSON; se dejó el commit local sin subir")
                return 1
            r = subprocess.run(["git", "-c", "core.editor=true", "rebase", "--continue"], capture_output=True, text=True, encoding="utf-8")
        print(f"reintento {intento + 1} tras mezclar con GitHub")
    print("no se pudo subir después de 3 intentos")
    return 1

if __name__ == "__main__":
    sys.exit(main())
