"""Fracción de depósitos (frente a roca) de cada proyecto según el Mapa Geológico de Chile 1:1.000.000.

Primera aproximación para C6. Lee las teselas del mapa 1:1M que usa GeoLente (../geolente-repo/data/geo,
SERNAGEOMIN 2003) y escribe app/datos/depositos.json. Cada jefe de proyecto puede reemplazar el valor por el
que mida en los mapas existentes de su área (ajuste «depositos» en la ficha).

Uso: python tools/depositos_1m.py
"""
import collections, glob, json
from pathlib import Path
from shapely.geometry import shape, Polygon
from shapely.ops import unary_union
from shapely.validation import make_valid
from pyproj import Geod

RAIZ = Path(__file__).resolve().parent.parent
GEO = RAIZ.parent / 'geolente-repo' / 'data'
G = Geod(ellps='WGS84')
km2 = lambda g: abs(G.geometry_area_perimeter(g)[0]) / 1e6 if not g.is_empty else 0.0

# Clasificación de las unidades del 1:1M. Criterio declarado en metodologia.html §2.7 (discutible y editable).
GRAVAS_NEOGENAS = {'M1c', 'MP1c', 'PPl1c'}           # abanicos aluviales, pedimento y piedemonte (tipo Gravas de Atacama)
CAT_DEPOSITO_Q = {'aluvial', 'fluvial'}              # Q1, Qa, Qc, Qf
CAT_OTROS = {'salar', 'duna', 'playa', 'glaciar', 'lacustre', 'remocion', 'marina'}
# MQs, Qe, Qm, Q1g*, lacustres neógenos (MP1l, PPl1l), remoción en masa (PPl1r), marinas litorales aterrazadas (MP1m, PPl1m, Pl1m)
EXCLUIR = {'Qan'}                                    # depósitos antrópicos (relaves): no cuentan como área mapeable


def grupo(cod, u):
    if cod in EXCLUIR:
        return None
    if cod in GRAVAS_NEOGENAS:
        return 'gravas_neogenas'
    if u['cat'] in CAT_DEPOSITO_Q:
        return 'q_aluvial_fluvial'
    if u['cat'] in CAT_OTROS:
        return 'otros_depositos'
    return 'roca'                                    # incluye Q3av, Q3t, Q3i: volcánicos cuaternarios (se separan productos y eventos)


def decodificar(r, q):
    out, x, y = [], 0, 0
    for i in range(0, len(r), 2):
        x += r[i]; y += r[i + 1]; out.append((x / q, y / q))
    return out


def main():
    U = json.loads((GEO / 'unidades.json').read_text(encoding='utf-8'))
    P = json.loads((RAIZ / 'datos' / 'proyectos.geojson').read_text(encoding='utf-8'))
    feats = [(f['properties']['id'], make_valid(shape(f['geometry']))) for f in P['features']]
    minx = min(g.bounds[0] for _, g in feats); maxx = max(g.bounds[2] for _, g in feats)
    miny = min(g.bounds[1] for _, g in feats); maxy = max(g.bounds[3] for _, g in feats)
    polys = {}
    for fn in glob.glob(str(GEO / 'geo' / '*.json')):
        nombre = Path(fn).stem
        if nombre == 'index':
            continue
        ty, tx = map(int, nombre.split('_'))          # teselas de 0,5°
        if tx * 0.5 > maxx or (tx + 1) * 0.5 < minx or ty * 0.5 > maxy or (ty + 1) * 0.5 < miny:
            continue
        d = json.loads(Path(fn).read_text(encoding='utf-8'))
        for p in d['p']:
            if p['id'] not in polys:
                anillos = [decodificar(r, d['q']) for r in p['r']]
                polys[p['id']] = (d['u'][p['u']], make_valid(Polygon(anillos[0], anillos[1:])))
    salida = {}
    for pid, g in feats:
        acc, por_unidad = collections.defaultdict(list), collections.Counter()
        for cod, pg in polys.values():
            gr = grupo(cod, U[cod])
            if gr and pg.intersects(g):
                x = pg.intersection(g); acc[gr].append(x)
                if gr != 'roca':
                    por_unidad[cod] += km2(x)
        a = {k: km2(unary_union(v)) for k, v in acc.items()}
        mapeado = sum(a.values())
        dep = a.get('q_aluvial_fluvial', 0) + a.get('gravas_neogenas', 0) + a.get('otros_depositos', 0)
        salida[pid] = {
            'fraccion': round(dep / mapeado, 3) if mapeado else None,
            'q_aluvial_fluvial': round(a.get('q_aluvial_fluvial', 0) / mapeado, 3) if mapeado else None,
            'gravas_neogenas': round(a.get('gravas_neogenas', 0) / mapeado, 3) if mapeado else None,
            'otros_depositos': round(a.get('otros_depositos', 0) / mapeado, 3) if mapeado else None,
            'km2_mapeado': round(mapeado), 'km2_proyecto': round(km2(g)),
            'unidades': {k: round(v / mapeado, 3) for k, v in por_unidad.most_common(8)} if mapeado else {},
        }
    out = {'fuente': 'Mapa Geológico de Chile 1:1.000.000 (SERNAGEOMIN, 2003), teselas de GeoLente',
           'criterio': 'depósito = unidades sedimentarias cenozoicas de relleno poco o no deformadas: Q aluvial, fluvial y de remoción '
                       'en masa + gravas neógenas aluviales (M1c, MP1c, PPl1c) + salares, eólicos, litorales, glaciares, '
                       'lacustres neógenos y marinos litorales aterrazados; volcánicos cuaternarios = roca; '
                       'fracción sobre la superficie continental chilena del proyecto',
           'proyectos': salida}
    (RAIZ / 'app' / 'datos' / 'depositos.json').write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    for pid, r in sorted(salida.items(), key=lambda kv: -(kv[1]['fraccion'] or 0)):
        print(f"{pid:28s} depósito {r['fraccion']:.2f} (Q {r['q_aluvial_fluvial']:.2f} · gravas {r['gravas_neogenas']:.2f} · "
              f"otros {r['otros_depositos']:.2f}) · {r['km2_mapeado']}/{r['km2_proyecto']} km² en Chile")


if __name__ == '__main__':
    main()
