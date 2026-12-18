"""Territorio continental chileno del norte, para recortar los proyectos a la frontera y la costa.

Fuente: contorno del Mapa Geológico de Chile 1:1.000.000 (SERNAGEOMIN, 2003), teselas de GeoLente
(../geolente-repo/data/geo). La unión de sus polígonos es el territorio que el mapa cartografía: termina en la
frontera con Perú, Bolivia y Argentina y en la costa. Los huecos interiores (lagos y glaciares sin unidad) se rellenan.
Escribe app/datos/chile_norte.geojson (simplificado a ~100 m: escala 1:1.000.000).

Uso: python tools/limite_chile.py
"""
import glob, json
from pathlib import Path
from shapely.geometry import Polygon, MultiPolygon, box, mapping, shape
from shapely.ops import unary_union
from shapely.validation import make_valid
from pyproj import Geod

RAIZ = Path(__file__).resolve().parent.parent
GEO = RAIZ.parent / 'geolente-repo' / 'data' / 'geo'
G = Geod(ellps='WGS84')
MARGEN = 1.5          # grados alrededor de los proyectos: cubre el anillo del entorno (C2)
HUECO_MIN_KM2 = 50    # huecos interiores menores (lagos, glaciares sin unidad) se rellenan


def decodificar(r, q):
    out, x, y = [], 0, 0
    for i in range(0, len(r), 2):
        x += r[i]; y += r[i + 1]; out.append((x / q, y / q))
    return out


def km2(g):
    return abs(G.geometry_area_perimeter(g)[0]) / 1e6


def main():
    P = json.loads((RAIZ / 'datos' / 'proyectos.geojson').read_text(encoding='utf-8'))
    b = unary_union([shape(f['geometry']) for f in P['features']]).bounds
    caja = box(b[0] - MARGEN, b[1] - MARGEN, b[2] + MARGEN, b[3] + MARGEN)
    polys, vistos = [], set()
    for fn in glob.glob(str(GEO / '*.json')):
        if Path(fn).stem == 'index':
            continue
        ty, tx = map(int, Path(fn).stem.split('_'))
        if not caja.intersects(box(tx * 0.5, ty * 0.5, (tx + 1) * 0.5, (ty + 1) * 0.5)):
            continue
        d = json.loads(Path(fn).read_text(encoding='utf-8'))
        for p in d['p']:
            if p['id'] in vistos:
                continue
            vistos.add(p['id'])
            a = [decodificar(r, d['q']) for r in p['r']]
            polys.append(make_valid(Polygon(a[0], a[1:])).buffer(0.0005))   # cierra rendijas entre polígonos vecinos
    tierra = unary_union(polys).buffer(-0.0005).intersection(caja)
    partes = list(tierra.geoms) if isinstance(tierra, MultiPolygon) else [tierra]
    limpias = []
    for pg in partes:
        if km2(pg) < 5:            # islotes y restos de borde
            continue
        huecos = [h for h in pg.interiors if km2(Polygon(h)) >= HUECO_MIN_KM2]
        limpias.append(Polygon(pg.exterior, huecos).simplify(0.001, preserve_topology=True))
    chile = MultiPolygon(limpias) if len(limpias) > 1 else limpias[0]
    geo = {'type': 'FeatureCollection', 'features': [{'type': 'Feature', 'properties': {
        'fuente': 'Contorno del Mapa Geológico de Chile 1:1.000.000 (SERNAGEOMIN, 2003)',
        'nota': 'Territorio continental chileno entre ' + f'{caja.bounds[1]:.1f}° y {caja.bounds[3]:.1f}°'},
        'geometry': json.loads(json.dumps(mapping(chile), default=list))}]}
    s = json.dumps(geo, separators=(',', ':'))
    # 5 decimales (~1 m) bastan
    import re
    s = re.sub(r'(\d+\.\d{5})\d+', r'\1', s)
    (RAIZ / 'app' / 'datos' / 'chile_norte.geojson').write_text(s, encoding='utf-8')
    print(f'partes {len(limpias)} · {km2(chile):,.0f} km² · {len(s) / 1024:.0f} KB')
    for f in P['features']:
        g = make_valid(shape(f['geometry']))
        print(f"  {f['properties']['id'][:30]:30s} {km2(g):7.0f} km² → {km2(g.intersection(chile)):7.0f} en Chile")


if __name__ == '__main__':
    main()
