"""KMZ de hojas PNG -> datos/proyectos.geojson (un Feature por proyecto, MultiPolygon de sus hojas).

Regla: cada carpeta del KMZ es un proyecto; cada hoja suelta en la raiz es un proyecto propio.
Una hoja repetida (mismo CODIGO) queda en la carpeta, no en la raiz.

Sectores adicionales: SECTORES_EXTRA suma a un proyecto las hojas de otros KMZ guardados en datos/
(mismo formato de atributos que la grilla PNG).

Uso: python tools/importar_kmz.py "C:/Users/.../Desktop/PNG Norte.kmz"
"""
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

from shapely.geometry import Polygon, MultiPolygon, mapping
from shapely.ops import unary_union

K = "{http://www.opengis.net/kml/2.2}"
RAIZ = Path(__file__).resolve().parents[1]

# Escala objetivo por proyecto (editable despues en la plataforma).
ESCALAS = {"la pacana": 250000, "sierra moreno": 250000}
ESCALA_DEFECTO = 100000
# Hojas que se suman a un proyecto existente (nombre de carpeta u hoja del KMZ principal -> KMZ en datos/).
# 2026-12-01: Carlos pidio sumar la hoja B46 Salar de Pular al proyecto Negro de Aras-Cerro Salin.
SECTORES_EXTRA = {"NEGRO DE ARAS-CERRO SALIN": ["pular.kmz"]}


def atributos(desc):
    """La descripcion es una tabla HTML de ArcGIS: <td>campo</td><td>valor</td>.
    La primera celda es el titulo de la tabla; desde la segunda van pares campo/valor.
    Ojo: en este KMZ CODIGO trae el codigo IGM (5-03-02-...) y CODIGO_IGM la hoja PNG (B39)."""
    celdas = [re.sub(r"<.*?>", "", c).strip() for c in re.findall(r"<td>(.*?)</td>", desc or "", re.S)]
    return {celdas[i]: celdas[i + 1] for i in range(1, len(celdas) - 1, 2)}


def poligonos(pm):
    out = []
    for poly in pm.iter(K + "Polygon"):
        anillo = poly.find(f"{K}outerBoundaryIs/{K}LinearRing/{K}coordinates")
        pts = [tuple(map(float, p.split(",")[:2])) for p in anillo.text.split()]
        out.append(Polygon(pts))
    return out


def hoja(pm):
    a = atributos(pm.findtext(K + "description"))
    return {
        "codigo": a.get("CODIGO_IGM", ""),
        "nombre": a.get("NOMBRE", "").title(),
        "codigo_igm": a.get("CODIGO", ""),
        "estado": a.get("ESTADO", ""),
        "geofisica": a.get("GEOFISICA", "").upper() in ("SI", "SÍ"),
        "geom": unary_union(poligonos(pm)),
    }


def main(kmz):
    with zipfile.ZipFile(kmz) as z:
        kml = next(n for n in z.namelist() if n.endswith(".kml"))
        doc = ET.fromstring(z.read(kml))
    base = doc.find(f"{K}Document/{K}Folder")
    if base is None:
        base = doc.find(K + "Document")
    grupos = {}  # nombre proyecto -> [hojas]
    sueltas = []
    for hijo in base:
        if hijo.tag == K + "Folder":
            nombre = hijo.findtext(K + "name").strip()
            grupos[nombre] = [hoja(pm) for pm in hijo.iter(K + "Placemark")]
        elif hijo.tag == K + "Placemark":
            sueltas.append(hoja(hijo))
    en_carpeta = {h["codigo"] for hs in grupos.values() for h in hs if h["codigo"]}
    for h in sueltas:
        if h["codigo"] and h["codigo"] in en_carpeta:
            print(f"  hoja {h['codigo']} {h['nombre']} repetida en la raiz: queda en su carpeta")
            continue
        grupos[h["nombre"] or h["codigo"]] = [h]

    for proyecto, archivos in SECTORES_EXTRA.items():
        destino = next((k for k in grupos if k.lower() == proyecto.lower()), None)
        if destino is None:
            sys.exit(f"SECTORES_EXTRA: no existe el proyecto {proyecto!r}")
        for arch in archivos:
            with zipfile.ZipFile(RAIZ / "datos" / arch) as z:
                d = ET.fromstring(z.read(next(n for n in z.namelist() if n.endswith(".kml"))))
            for pm in d.iter(K + "Placemark"):
                h = hoja(pm)
                if h["codigo"] and h["codigo"] in {x["codigo"] for x in grupos[destino]}:
                    continue
                grupos[destino].append(h)
                print(f"  + {h['codigo']} {h['nombre']} ({arch}) -> {destino}")

    feats = []
    for nombre, hs in grupos.items():
        nombre_bonito = nombre[:1].upper() + nombre[1:]
        geom = unary_union([h["geom"] for h in hs])
        if isinstance(geom, Polygon):
            geom = MultiPolygon([geom])
        feats.append({
            "type": "Feature",
            "properties": {
                "id": re.sub(r"[^a-z0-9]+", "-", nombre.lower()).strip("-"),
                "nombre": nombre_bonito,
                "escala": ESCALAS.get(nombre.lower(), ESCALA_DEFECTO),
                "hojas": [{k: v for k, v in h.items() if k != "geom"} for h in hs],
            },
            "geometry": mapping(geom),
        })
    salida = RAIZ / "datos" / "proyectos.geojson"
    salida.write_text(json.dumps({"type": "FeatureCollection", "features": feats}, ensure_ascii=False, indent=1),
                      encoding="utf-8")
    for f in feats:
        p = f["properties"]
        print(f"{p['nombre']:<32} 1:{p['escala']:>7,}  hojas: {', '.join(h['codigo'] or h['nombre'] for h in p['hojas'])}")
    print(f"-> {salida} ({len(feats)} proyectos)")


if __name__ == "__main__":
    main(sys.argv[1])
