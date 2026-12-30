# Tablero del tiempo: Lima y costa norte

Página: https://paul1096.github.io/tablero-tiempo/

Tablero personal para analizar el tiempo en Lima y la costa norte del Perú. Se actualiza cada hora con GitHub Actions y no depende de ninguna PC.

## Qué muestra

| Vista | Fuente | Cómo llega |
|---|---|---|
| Estaciones Lima y norte: lluvia y temperatura por hora, lluvia de los últimos 7 días | SENAMHI, gráfico público de cada estación automática | El robot la lee cada hora y la guarda en `data/ema/` |
| Aeropuertos: T, Td, HR, viento, presión, tiempo presente | aviationweather.gov (METAR) | El robot, cada hora, en `data/metar/` |
| Modelos GFS, ECMWF e ICON con lo observado encima | Open-Meteo | El navegador, al abrir la página |
| Satélite GOES-19 | NOAA STAR | El navegador, al abrir la página |

## Datos

- `data/estaciones.json`: estaciones automáticas elegidas por zona (lista pública del mapa de estaciones SENAMHI).
- `data/ema/AAAA-MM-DD.json`: por estación, 144 casillas de 10 minutos con `pp` (mm) y `t` (°C). `null` es que no llegó dato. Las estaciones horarias llenan solo la casilla de la hora en punto.
- `data/metar/AAAA-MM-DD.json`: METAR por aeropuerto y hora local.
- `data/estado.json`: hora de la última corrida y resultado por fuente.

Datos crudos, sin control de calidad. No es un producto oficial; los avisos y pronósticos oficiales son del SENAMHI.

## Correr a mano

```
python scripts/actualizar.py
python -m http.server 8000
```
