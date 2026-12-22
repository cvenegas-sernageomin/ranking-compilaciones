"""Precarga del inventario para el ranking de compilaciones -> app/datos/inventario.json

Fuentes (todas locales salvo los toponimos IGM, que se guardan en cache):
  1. Cartas oficiales: manifest.json de cartas-geologicas-sernageomin (bounds ya auditados)
     + extension de las GDB de gdb_extraidos que no estan en el manifest.
  2. Datos duros: datos/*.json del visor GeoChile (geocronologia, fosiles, estructuras, yacimientos)
     + edades compiladas en proyectos de compilacion en curso (COMPILACIONES: GPKG con GB_GEOCRONOLOGIA).
  3. Antecedentes: lista de REFERENCIAS de los PDF de las cartas del entorno (Bibliografia del RAG),
     referencias citadas en los datos puntuales y articulos de Andean Geology (articulos.geojson).
     Una referencia se ubica en un proyecto si su TITULO nombra un toponimo IGM de esa area.

Uso: python tools/precargar.py [--sin-red]
"""
import hashlib
import json
import math
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import pymupdf
from shapely.geometry import box, shape, mapping, Point
from shapely.ops import unary_union

sys.stdout.reconfigure(encoding="utf-8")
RAIZ = Path(__file__).resolve().parents[1]
PROY = RAIZ.parent
MANIFEST = PROY / "cartas-geologicas-sernageomin" / "manifest.json"
GDB_DIR = PROY / "cartas-geologicas-sernageomin" / "_mapas_por_ingresar" / "gdb_extraidos"
CATALOGO = PROY / "publicaciones-sernageomin" / "catalogo.json"
VISOR = PROY / "Geo_Repo_Maule_Sernageomin" / "datos"
PDFS = PROY / "Generador de Cartas e Informes geologicos" / "Bibliografía"
ANDEAN = PROY / "Andean-Geology" / "articulos.geojson"
SALIDA = RAIZ / "app" / "datos" / "inventario.json"
CACHE_TOPO = RAIZ / "datos" / "cache_toponimos.json"

# Compilaciones en curso: GPKG con la capa GB_GEOCRONOLOGIA (esquema GDB M341, SRC EPSG:31994).
# Se suman a la geocronologia del visor (sin repetir puntos) y sus referencias entran como antecedentes.
COMPILACIONES = [PROY / "carta-ollague" / "04_salidas" / "sig" / "ollague_puntos.gpkg"]
# Edades con coordenadas de antecedentes analizados a mano (laminas georreferenciadas, articulos): datos/edades_extra.csv
EDADES_EXTRA = RAIZ / "datos" / "edades_extra.csv"
YACIMIENTOS_EXTRA = RAIZ / "datos" / "yacimientos_extra.csv"   # ocurrencias minerales con coordenadas (cuadros de hojas vecinas)
# Cartas oficiales que no estan en el manifest ni en el portal (solo lamina escaneada y georreferenciada)
CARTAS_EXTRA = [
    {"id": "DT-4_Socompa-Pular", "informe": "DT-4", "titulo": "Mapa geológico del área de los volcanes Socompa y Pular, Región de Antofagasta",
     "escala": 100000, "anio": 1991, "autor": "Ramírez, C.F.; Gardeweg, M.; Davidson, J.; Pino, H.", "categoria": "Documentos de Trabajo",
     "bbox": [-68.5, -24.5, -68.0, -24.0], "fuente": "lamina",
     "nota": "Lámina escaneada y georreferenciada (OneDrive 09 Socompa/PROYECTO NORTE 2027). Solo cartografía el lado chileno."},
]
METODO_GDB = {"ARAR": "Ar-Ar", "KAR": "K-Ar", "UPB": "U-Pb", "C14": "14C", "RBSR": "Rb-Sr", "REOS": "Re-Os"}

ANILLO_GRADOS = 0.6  # radio de busqueda de cartas y PDF del entorno (se refina por proyecto en la app)


def norm(s):
    s = unicodedata.normalize("NFD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", s).strip()


def escala_num(txt):
    m = re.search(r"1\s*:\s*([\d.,]+)", txt or "")
    return int(re.sub(r"[.,]", "", m.group(1))) if m else None


# ---------------------------------------------------------------- 1. cartas oficiales
def cartas_oficiales():
    out = []
    vistos = set()
    for m in json.loads(MANIFEST.read_text(encoding="utf-8"))["mapas"]:
        b = m["bounds"]
        out.append({
            "id": m["id"], "informe": m.get("informe", ""), "titulo": m.get("titulo", ""),
            "escala": escala_num(m.get("escala")), "anio": int(m["anio"]) if str(m.get("anio", "")).isdigit() else None,
            "autor": m.get("autor", ""), "categoria": m.get("categoria", ""),
            "bbox": [b["w"], b["s"], b["e"], b["n"]], "fuente": "manifest",
        })
        vistos.add(norm(m.get("informe", "")))
    # GDB del portal que no estan en el manifest
    catalogo = {c["codigo"]: c for c in json.loads(CATALOGO.read_text(encoding="utf-8"))}
    try:
        import pyogrio
        from pyproj import Transformer
    except ImportError:
        print("  (sin pyogrio: se omiten las GDB fuera del manifest)")
        return out
    for carpeta in sorted(GDB_DIR.iterdir()):
        if not carpeta.is_dir():
            continue
        mm = re.search(r"(?:GB-([\dC-]+)_)?(M\d+)", carpeta.name)
        if not mm:
            continue
        gb, mcod = mm.group(1), mm.group(2)
        if gb and norm("GB-" + gb) in vistos:
            for o in out:
                if norm(o["informe"]) == norm("GB-" + gb):
                    o["tieneGdb"] = True
            continue
        gdbs = list(carpeta.rglob("*.gdb"))
        if not gdbs:
            continue
        try:
            capas = [c[0] for c in pyogrio.list_layers(gdbs[0])]
            capa = next((c for c in capas if re.search(r"UNIDAD|GEOLOG", c, re.I)), capas[0])
            info = pyogrio.read_info(gdbs[0], layer=capa, force_total_bounds=True)
            x0, y0, x1, y1 = info["total_bounds"]
            t = Transformer.from_crs(info["crs"], "EPSG:4326", always_xy=True)
            xs, ys = t.transform([x0, x1, x0, x1], [y0, y0, y1, y1])
        except Exception as e:  # GDB bloqueada o esquema raro: se avisa y se sigue
            print(f"  GDB {carpeta.name}: {e.__class__.__name__}")
            continue
        c = catalogo.get(mcod, {})
        if any(norm(o["informe"]) == norm(mcod) for o in out):
            continue
        bb = box(min(xs), min(ys), max(xs), max(ys))
        # La misma carta con otro codigo (GB-199 en el manifest = M312 en el portal): se reconoce por
        # la huella (IoU > 0,6) y solo se marca que tiene GDB.
        gemela = next((o for o in out if o["fuente"] == "manifest" and
                       (lambda b2: bb.intersection(b2).area / bb.union(b2).area)(box(*o["bbox"])) > 0.6), None)
        if gemela:
            gemela["tieneGdb"] = True
            continue
        out.append({
            "id": carpeta.name, "informe": ("GB-" + gb) if gb else mcod, "titulo": c.get("titulo", carpeta.name),
            "escala": escala_num(c.get("escala")), "anio": int(c["ano"]) if str(c.get("ano", "")).isdigit() else None,
            "autor": c.get("autor", ""), "categoria": c.get("serie", ""),
            "bbox": [round(min(xs), 5), round(min(ys), 5), round(max(xs), 5), round(max(ys), 5)], "fuente": "gdb",
        })
        vistos.add(norm(out[-1]["informe"]))
    return out


# ---------------------------------------------------------------- 2. datos duros
def col(d, k, i):
    v = d.get(k)
    if v is None:
        return None
    if isinstance(v, dict):  # columna diccionario: {"d": valores, "v": indices}
        j = v["v"][i]
        return None if j is None or j < 0 else v["d"][j]
    return v[i]


CAMPOS = {
    "geocronologia": ["metodo", "edad_ma", "unidad", "referencia", "material"],
    "fosiles": ["taxon", "unidad", "referencia", "periodo"],
    "estructuras": ["tipo"],
    "yacimientos": ["sustancia", "referencia"],
}


def datos_duros():
    out = {}
    for tipo, campos in CAMPOS.items():
        d = json.loads((VISOR / f"{tipo}.json").read_text(encoding="utf-8"))
        esc = d["esc"]
        filas = []
        for i in range(d["n"]):
            fila = [round(d["lon"][i] / esc, 5), round(d["lat"][i] / esc, 5)]
            fila += [col(d, c, i) for c in campos]
            filas.append(fila)
        out[tipo] = {"campos": ["lon", "lat"] + campos, "filas": filas}
        print(f"  {tipo}: {len(filas)}")
    edades_compiladas(out["geocronologia"]["filas"])
    edades_extra(out["geocronologia"]["filas"])
    yacimientos_extra(out["yacimientos"]["filas"])
    return out


def yacimientos_extra(filas):
    """Agrega datos/yacimientos_extra.csv (lon, lat, sustancia, nombre, referencia), sin repetir puntos del visor."""
    import csv
    if not YACIMIENTOS_EXTRA.exists():
        return
    ya = {(round(f[0], 3), round(f[1], 3)) for f in filas}
    n = 0
    with YACIMIENTOS_EXTRA.open(encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            lon, lat = float(r["lon"]), float(r["lat"])
            if (round(lon, 3), round(lat, 3)) in ya:
                continue
            filas.append([lon, lat, r["sustancia"], f'{r["referencia"]} ({r["nombre"]})'])
            n += 1
    print(f"  + yacimientos_extra.csv: {n} ocurrencias")


def edades_extra(filas):
    """Agrega datos/edades_extra.csv (edades leidas de laminas y articulos), sin repetir las del visor."""
    import csv
    if not EDADES_EXTRA.exists():
        return
    ya = {(round(f[0], 3), round(f[1], 3), f[3]) for f in filas}
    n = 0
    with EDADES_EXTRA.open(encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            lon, lat, edad = float(r["lon"]), float(r["lat"]), float(r["edad_ma"])
            if (round(lon, 3), round(lat, 3), edad) in ya:
                continue
            filas.append([lon, lat, r["metodo"] or None, edad, r["unidad"] or None, r["referencia"], r["material"] or None])
            n += 1
    print(f"  + edades_extra.csv: {n} edades")


def edades_compiladas(filas):
    """Agrega las edades de los GPKG de COMPILACIONES que no estan ya en el visor (mismo punto ~100 m y misma edad)."""
    import sqlite3
    from pyproj import Transformer
    a_wgs = Transformer.from_crs(31994, 4326, always_xy=True)
    ya = {(round(f[0], 3), round(f[1], 3), f[3]) for f in filas}
    for gpkg in COMPILACIONES:
        if not gpkg.exists():
            print(f"  (sin {gpkg.name})")
            continue
        con = sqlite3.connect(f"file:{gpkg}?mode=ro", uri=True)
        n = rep = 0
        for e, nn, mat, edad, um, unidad, ref, material in con.execute(
                "select UTM_ESTE, UTM_NORTE, MATERIAL_DAT, EDAD, UNIDAD_MEDIDA, UNIDAD_GEOLOGICA, REFERENCIA, MATERIAL_DAT"
                " from GB_GEOCRONOLOGIA where UTM_ESTE is not null and EDAD is not null"):
            lon, lat = a_wgs.transform(e, nn)
            metodo = METODO_GDB.get((mat or "").split("-")[2] if (mat or "").count("-") >= 2 else "", None)
            edad_ma = edad / 1e6 if um and "14C" in um else edad  # 14C viene en anos AP
            k = (round(lon, 3), round(lat, 3), edad_ma)
            if k in ya:
                rep += 1
                continue
            ya.add(k)
            filas.append([round(lon, 5), round(lat, 5), metodo, edad_ma, unidad, ref, material])
            n += 1
        con.close()
        print(f"  + {gpkg.parent.parent.parent.name}: {n} edades compiladas ({rep} ya estaban en el visor)")


# ---------------------------------------------------------------- 3a. toponimos IGM
SECCIONES = [("A", -17.5, -21.0), ("B", -21.0, -25.0), ("C", -25.0, -28.0), ("D", -28.0, -31.0),
             ("E", -31.0, -34.0), ("F", -34.0, -37.0), ("G", -37.0, -40.0), ("H", -40.0, -43.0),
             ("I", -43.0, -46.0), ("J", -46.0, -49.0), ("K", -49.0, -52.0), ("L", -52.0, -56.54)]
URL_IGM = "https://gis.inv.igm.cl/host/rest/services/Hosted/{}/FeatureServer/0/query"


def arreglar(s):
    if re.search("Ã[\u0080-¿]", s or ""):
        try:
            return s.encode("latin-1").decode("utf-8")
        except UnicodeError:
            return s
    return s


def toponimos_igm(bbox, sin_red):
    cache = json.loads(CACHE_TOPO.read_text(encoding="utf-8")) if CACHE_TOPO.exists() else {}
    clave = ",".join(f"{v:.3f}" for v in bbox)
    if clave in cache:
        return cache[clave]
    if sin_red:
        return []
    x0, y0, x1, y1 = bbox
    nombres = set()
    for sec, n, s in SECCIONES:
        if y1 < s or y0 > n:
            continue
        offset = 0
        while True:
            q = {"f": "json", "where": "1=1", "outFields": "texto", "returnGeometry": "false",
                 "geometryType": "esriGeometryEnvelope", "inSR": "4326",
                 "geometry": f"{x0},{y0},{x1},{y1}", "spatialRel": "esriSpatialRelIntersects",
                 "resultOffset": offset, "resultRecordCount": 2000}
            url = URL_IGM.format(sec) + "?" + urllib.parse.urlencode(q)
            req = urllib.request.Request(url, headers={"User-Agent": "ranking-compilaciones/0.1"})
            r = json.loads(urllib.request.urlopen(req, timeout=60).read().decode("utf-8"))
            if "error" in r:  # ArcGIS responde 200 con el error en el cuerpo
                raise RuntimeError(f"IGM {sec}: {r['error']}")
            feats = r.get("features", [])
            nombres.update(arreglar(f["attributes"]["texto"]) for f in feats if f["attributes"].get("texto"))
            if not r.get("exceededTransferLimit") or not feats:
                break
            offset += len(feats)
            time.sleep(0.3)
    cache[clave] = sorted(nombres)
    CACHE_TOPO.parent.mkdir(exist_ok=True)
    CACHE_TOPO.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    return cache[clave]


GENERICOS = {"cerro", "cerros", "quebrada", "qda", "volcan", "salar", "pampa", "laguna", "rio", "estero", "portezuelo",
             "loma", "lomas", "sierra", "cordon", "punta", "caleta", "bahia", "morro", "mina", "minas", "oficina",
             "aguada", "vega", "vegas", "pozo", "estacion", "llano", "llanos", "cuesta", "paso", "alto", "altos",
             "cumbre", "fundo", "hacienda", "pueblo", "caserio", "ex", "la", "las", "el", "los", "de", "del", "y",
             "san", "santa", "nuevo", "nueva", "grande", "chico", "chica", "blanco", "blanca", "negro", "negra",
             "colorado", "colorada", "verde", "amarillo", "amarilla", "rojo", "roja", "alto", "bajo", "norte", "sur",
             "este", "oeste", "central", "viejo", "vieja", "seco", "seca", "agua", "aguas", "salado", "salada",
             "dulce", "pan", "azucar", "campamento", "tranque", "planta", "faro", "isla", "islote", "puerto",
             "chile", "andes", "puna", "altiplano", "atacama", "antofagasta", "tarapaca", "desierto", "region",
             "moreno", "ramirez", "perez", "garcia", "gonzalez", "munoz", "rojas", "diaz", "lopez", "silva",
             # palabras comunes del castellano que tambien son toponimos (dan coincidencias espurias)
             "peninsula", "pedro", "buena", "bueno", "esperanza", "rosario", "santiago", "campo", "campos", "blancas",
             "blancos", "muerto", "muerta", "limon", "algarrobo", "compania", "rumbo", "clima", "valle", "playa",
             "playas", "juntas", "posada", "sulfato", "azufre", "azufrera", "guanaco", "guanacos", "campana",
             "providencia", "aroma", "gorda", "gordo", "union", "victoria", "carmen", "maria", "jesus", "cruz",
             "pajonales", "mercedes", "dolores", "concepcion", "paloma", "palomas", "toro", "toros", "leones",
             "condor", "condores", "piedra", "piedras", "puente", "barrancas", "barranco", "tierra", "tierras",
             "laguna", "lagunas", "cuevas", "cueva", "vertiente", "vertientes", "salitrera", "salitre", "caliche",
             "corral", "corrales", "mesa", "mesada", "tambo", "tambillo", "ojos", "ojo", "chimenea", "volcanes",
             "portada", "ventana", "cobre", "plata", "fortuna", "porvenir", "carolina", "orientales", "occidental",
             "yacimiento", "yacimientos", "rocas", "vicuna", "vicunas", "canas", "rinconada", "estacion",
             # revision una a una de las referencias ubicadas (2026-12-22): ninguna coincidencia era del area
             "abril", "chilena", "monos", "francisco", "martin", "california", "rincon", "romero", "marmol", "carlos",
             "oriente", "mirador", "negras", "grandes", "penas", "pinto", "tetas"}


# Toponimos del area que tienen un homonimo famoso en otra region (dan falsos positivos en titulos).
AMBIGUOS = {"salvador", "rio salvador", "potrerillos", "copiapo", "domeyko", "vallenar", "chanaral", "taltal",
            "mejillones", "escondida", "tamarugal", "calama", "atacama", "loa", "cerrillos", "hornitos", "inca",
            # idem, 2026-12-22: el lugar conocido por ese nombre esta fuera del proyecto
            "apacheta",     # volcan Apacheta-Aguilucho (21,8 S), al sur de Ollague
            "lagunillas",   # pampa Lagunillas (Iquique) y Manazo-Lagunillas (Peru)
            "lautaro",      # volcan Lautaro (Patagonia); la caleta sigue como "caleta lautaro"
            "catalina", "ballena",      # sierra de Varas / cordillera de Domeyko (23,7-25 S), no Pisagua
            "pintados", "bellavista",   # salar de Pintados-Bellavista (20,5-20,9 S)
            "pingo",        # cordon de Lila y cerro del Pingo
            "llamara",      # salar de Llamara (21,1-21,4 S; 69,6 O)
            "poruna",       # volcan La Poruna (21,9 S)
            "hospicio"}     # Alto Hospicio (20,3 S)

# Referencias cuyo titulo nombra un toponimo del area pero que no la tratan (leidas una a una, 2026-12-22).
NO_UBICAR = {
    "r58711": "Carta Guatacondo (20,5-21 S; 69-69,5 O): colinda con dos proyectos, no esta dentro de ninguno",
    "r4badd": "Paleozoico de la sierra de Almeida, al oeste de Monturaqui: fuera del area",
    "r8f5dc": "Paleozoico de la sierra de Almeida, al oeste de Monturaqui: fuera del area",
    "re6324": "complejo de domos Chascon-Runtu Jarita, Bolivia",
    "rc8648": "historia del puerto de Cobija, no es un trabajo geologico",
    "r1db25": "cuadrangulo Chitigua y parte occidental de Cerro Palpana, al sur del area",
    "r7de66": "cuadrangulo Chitigua y parte occidental de Cerro Palpana, al sur del area",
}


def claves_topo(nombres):
    """Toponimo -> palabras distintivas (>=5 letras, no genericas). 'Volcan Lascar' -> {'lascar'}."""
    out = set()
    for n in nombres:
        pal = [p for p in re.findall(r"[a-z]+", norm(n)) if len(p) >= 5 and p not in GENERICOS]
        if pal:
            out.add(" ".join(pal))
    return out


# ---------------------------------------------------------------- 3b. referencias de los PDF
INI_REF = re.compile(r"^\s*(REFERENCIAS(\s+BIBLIOGR[AÁ]FICAS)?|BIBLIOGRAF[IÍ]A|REFERENCES)\s*$", re.M | re.I)
INI_REF_MAY = re.compile(r"^\s*(REFERENCIAS(\s+BIBLIOGR[AÁ]FICAS)?|BIBLIOGRAF[IÍ]A|REFERENCES)\s*$", re.M)
FIN_REF = re.compile(r"^\s*(ANEXO|AP[EÉ]NDICE|TABLA\s+\d|FIGURA\s+\d|[IÍ]NDICE)\b", re.M)
INI_ENT = re.compile(r"^[A-ZÁÉÍÓÚÑÜ'][A-Za-zÁÉÍÓÚÑÜáéíóúñü'’\- ]{1,40},\s*[A-ZÁÉÍÓÚÑ][\.\- ]")
ANIO = re.compile(r"\b(1[89]\d\d|20[0-3]\d)[a-z]?\b")


def pdf_de(informe):
    """GB-207 -> CGCH_GB_207_TextoyMapa.pdf ; GB-141-142 -> CGCH_GB_141_142 ; CGCH-24 -> CGCH_24."""
    m = re.match(r"(GB|CGCH)-([\d-]+)", informe or "")
    if not m:
        return None
    num = m.group(2).replace("-", "_")
    nombre = f"CGCH_GB_{num}_TextoyMapa.pdf" if m.group(1) == "GB" else f"CGCH_{num}_TextoyMapa.pdf"
    p = PDFS / nombre
    return p if p.exists() else None


# Inicio de otra referencia pegada a la anterior: ". Apellido, N." con un anio poco despues.
OTRA_ENT = re.compile(r"(?<=[.\)\]])\s+(?:\(\*\)\s*)?(?=[A-ZÁÉÍÓÚÑŠŽ][\w'’\-]+(?:\s[A-ZÁÉÍÓÚÑ][\w'’\-]+)?,\s*[A-Z]\.[^()]{0,250}?\b(?:1[89]\d\d|20[0-3]\d)\b)")
EXTRANJERO = re.compile(r"bolivia|sergeomin|argentin|segemar|la paz\b|buenos aires|ingemmet|peru\b")


def sin_cola(e, desde):
    """Texto de la entrada sin las referencias siguientes que la extraccion dejo pegadas (solo para clasificarla)."""
    m = OTRA_ENT.search(e, desde)
    return e[:m.start()] if m else e


def tipo_ref(t):
    tl = norm(t)
    # hojas y mapas de los servicios de paises vecinos: antecedente (C3), nunca cobertura oficial chilena (C1)
    if EXTRANJERO.search(tl) and re.search(r"\bhojas? |mapas? tematic|carta geologica de bolivia", tl):
        return "informe"
    if re.search(r"inedito|unpublished", tl) and re.search(r"\binforme", tl):
        return "informe"
    if re.search(r"carta geol(ogica|\.) de chile|carta\.? geol\. chile|mapas geologicos|\bhojas? .* escala|serie geologia basica", tl):
        return "carta_oficial"
    if re.search(r"memoria (de )?titulo|tesis|thesis|dissertation|magister|doctoral|ph\.? ?d", tl):
        return "tesis"
    if re.search(r"congreso|congress|simposio|symposium|abstracts?|resumen|actas", tl):
        return "congreso"
    if re.search(r"informe|inedito|unpublished|report|enami|codelco|corfo|iig\b|sernageomin, (informe|archivo)", tl):
        return "informe"
    if re.search(r"\b\d+\s*\(\d+\)|\d+\s*:\s*\d+\s*-\s*\d+|journal|revista|bulletin|geology\b|tectonics|andean", tl):
        return "articulo"
    return "otro"


def referencias_pdf(pdf):
    doc = pymupdf.open(pdf)
    paginas = [p.get_text() for p in doc]
    # Candidatas: paginas con el titulo en MAYUSCULAS (los "Referencias" en minuscula suelen ser
    # encabezados de columna de tablas). Se elige la que tiene mas lineas con forma de referencia detras.
    def puntaje(i):
        cuerpo = INI_REF.split(paginas[i], maxsplit=1)[-1] + "\n".join(paginas[i + 1:i + 3])
        return sum(1 for l in cuerpo.splitlines() if INI_ENT.match(l.strip()) and ANIO.search(l))
    cand = [i for i, t in enumerate(paginas) if INI_REF_MAY.search(t)]
    cand = cand or [i for i, t in enumerate(paginas) if INI_REF.search(t)]
    if not cand:
        return []
    ini = max(cand, key=lambda i: (puntaje(i), i))
    # la seccion empieza en la ultima pagina con el titulo que tenga texto de referencias detras
    txt = INI_REF.split(paginas[ini], maxsplit=1)[-1]
    for p in paginas[ini + 1:]:
        if FIN_REF.search(p[:200]):
            break
        txt += "\n" + p
    entradas, actual = [], ""
    for linea in txt.splitlines():
        l = linea.strip()
        if not l or re.fullmatch(r"[-\d\s]+", l):  # numeros de pagina
            continue
        if INI_ENT.match(l) and ANIO.search(l) and actual:
            entradas.append(actual)
            actual = l
        else:
            actual = (actual + " " + l).strip()
    if actual:
        entradas.append(actual)
    out = []
    for e in entradas:
        e = re.sub(r"\s+", " ", e).replace("- ", "")
        a = ANIO.search(e)
        if not a or len(e) < 25:
            continue
        autores = e[:a.start()].strip(" .,;(")
        resto = e[a.end():].lstrip(" .,):-")
        titulo = re.split(r"(?<=[a-záéíóúñ\)])\.\s", resto, maxsplit=1)[0][:300]
        out.append({"autores": autores[:200], "anio": int(a.group(1)), "titulo": titulo, "texto": e[:600],
                    "tipo": tipo_ref(sin_cola(e, a.end()))})
    return out


LAT = re.compile(r"(\d{2})\s*°\s*(?:(\d{1,2})\s*['’´]\s*)?(?:S\b|lat)?\s*(?:-|–|a|y|al?)\s*(\d{2})\s*°\s*(?:(\d{1,2})\s*['’´])?", re.I)


def latitudes_citadas(t):
    """'(21°-22°30'S)' -> (21.0, 22.5) en grados sur positivos; solo rangos de hasta 3 grados entre 17 y 56 S."""
    m = LAT.search(t or "")
    if not m:
        return None
    a = int(m.group(1)) + int(m.group(2) or 0) / 60
    b = int(m.group(3)) + int(m.group(4) or 0) / 60
    a, b = sorted((a, b))
    return (a, b) if 17 <= a <= 56 and 17 <= b <= 56 and b - a <= 3 else None


def texto_topo(s):
    """Titulo en minusculas, sin tildes y con la puntuacion como espacio: 'Volcan Lascar, Chile' contiene ' lascar '.
    (Hasta la v16 la coma o el punto pegados al nombre hacian perder la referencia.) Igual que textoTopo() en idc.js."""
    return " " + re.sub(r"[^a-z0-9]+", " ", norm(s)).strip() + " "


DISTINTIVA = {"carta", "cartas", "hoja", "hojas", "geologia", "geologica", "region", "escala", "mapa", "area", "provincia", "chile",
              "antofagasta", "tarapaca", "atacama", "regiones", "cerro", "salar", "sierra"}


def carta_con_huella(r, cartas):
    """La carta oficial citada, ¿es una de las que ya tienen huella (en cualquier parte del pais)? Mismo anio +-1 y
    todas las palabras distintivas de su titulo, o al menos dos, en comun."""
    pal = {w for w in re.findall(r"[a-z]{5,}", texto_topo(r["titulo"]))} - DISTINTIVA
    for c in cartas:
        pc = {w for w in re.findall(r"[a-z]{5,}", texto_topo(c.get("titulo") or ""))} - DISTINTIVA
        com = pal & pc
        if com and abs((c.get("anio") or 0) - r["anio"]) <= 1 and (len(com) >= 2 or com == pal or com == pc):
            return c["informe"] or c["id"]
    return None


def primer_apellido(autores):
    """'Grunder et al.' / 'Grunder, A.L.; Klemetti' / 'Baker y Francis' -> 'grunder' / 'baker'."""
    return norm(re.split(r"[,;(]| et al| y | and ", autores or "")[0])


def clave_ref(r):
    primer = norm(re.split(r"[,;]", r["autores"] or "")[0])
    return f"{primer}|{r['anio']}|{norm(r['titulo'])[:40]}"


# ---------------------------------------------------------------- principal
def main():
    sin_red = "--sin-red" in sys.argv
    proyectos = json.loads((RAIZ / "datos" / "proyectos.geojson").read_text(encoding="utf-8"))["features"]
    geoms = {p["properties"]["id"]: shape(p["geometry"]) for p in proyectos}
    zona = unary_union([g.buffer(ANILLO_GRADOS) for g in geoms.values()])

    print("1. Cartas oficiales")
    cartas = cartas_oficiales() + CARTAS_EXTRA
    print(f"  {len(cartas)} cartas ({sum(c['fuente'] == 'gdb' for c in cartas)} solo desde GDB)")

    print("2. Datos duros")
    duros = datos_duros()

    print("3. Toponimos IGM por proyecto")
    topo = {}
    for pid, g in geoms.items():
        nombres = toponimos_igm(list(g.bounds), sin_red)
        hojas = [h["nombre"] for p in proyectos if p["properties"]["id"] == pid for h in p["properties"]["hojas"]]
        partes = [w.strip() for h in hojas for w in re.split(r"[-–]", h) if w.strip()]
        claves = claves_topo(nombres) | {norm(w) for w in partes if len(norm(w)) >= 5}
        topo[pid] = sorted(claves - AMBIGUOS)
        print(f"  {pid}: {len(nombres)} toponimos -> {len(topo[pid])} claves")

    print("4. Referencias de los PDF de cartas del entorno")
    refs = {}
    tareas = [(c, pdf_de(c["informe"])) for c in cartas if box(*c["bbox"]).intersects(zona)]
    tareas = [(c, pdf) for c, pdf in tareas if pdf]
    with ProcessPoolExecutor(max_workers=3) as ex:      # el orden de map() es el de las tareas: resultado reproducible
        listas = list(ex.map(referencias_pdf, [pdf for _, pdf in tareas]))
    for (c, pdf), lista in zip(tareas, listas):
        print(f"  {c['informe']:<12} {pdf.name}: {len(lista)} referencias")
        for r in lista:
            k = clave_ref(r)
            if k not in refs:
                refs[k] = {**r, "citada_en": []}
            refs[k]["citada_en"].append(c["informe"])

    print("5. Referencias citadas en los datos puntuales")
    for tipo, d in duros.items():
        if "referencia" not in d["campos"]:
            continue
        j = d["campos"].index("referencia")
        for f in d["filas"]:
            ref = f[j]
            if not ref or not Point(f[0], f[1]).within(zona):
                continue
            a = ANIO.search(ref)
            if not a or re.search(r"este trabajo|sin informaci", ref, re.I):
                continue
            r = {"autores": ref[:a.start()].strip(" ,(."), "anio": int(a.group(1)), "titulo": "", "texto": ref,
                 "tipo": "dato_puntual"}
            k = clave_ref(r)
            # la misma obra ya esta como referencia con titulo (PDF de cartas): no se cuenta dos veces
            pa = (primer_apellido(r["autores"]), r["anio"])
            gemela = next((q for q in refs.values() if q["tipo"] != "dato_puntual"
                           and (primer_apellido(q["autores"]), q["anio"]) == pa), None)
            if gemela is not None:
                gemela.setdefault("puntos", []).append([f[0], f[1]])
                continue
            refs.setdefault(k, {**r, "citada_en": [], "puntos": []})
            refs[k].setdefault("puntos", []).append([f[0], f[1]])

    print("6. Andean Geology")
    andean = []
    for f in json.loads(ANDEAN.read_text(encoding="utf-8"))["features"]:
        if not f.get("geometry"):
            continue
        g = shape(f["geometry"])
        if not g.intersects(zona):
            continue
        p = f["properties"]
        andean.append({"id": p["id"], "titulo": p["titulo"], "autores": p["autores"], "anio": int(p["anio"]),
                       "doi": p.get("doi", ""), "lugar": p.get("lugar", ""), "confianza": p.get("confianza", ""),
                       "geom": mapping(g.simplify(0.01)), "tipo": "articulo"})
    print(f"  {len(andean)} articulos en la zona")

    print("7. Ubicar referencias por toponimo del titulo (o latitud citada)")
    lat_rango = {pid: (g.bounds[1], g.bounds[3]) for pid, g in geoms.items()}
    ubicadas = 0
    for k, r in refs.items():
        # id estable: no cambia al regenerar (los descartes del equipo apuntan a el)
        r["id"] = "r" + hashlib.sha1(k.encode("utf-8")).hexdigest()[:12]
        # un dato puntual no tiene titulo: su texto es el autor (el apellido "Romero" no es un toponimo)
        t = "" if r["tipo"] == "dato_puntual" else texto_topo(r["titulo"] or r["texto"])
        lats = latitudes_citadas(r["titulo"] or r["texto"])
        r["ubicacion"] = {}
        for pid, claves in topo.items():
            n = sum(1 for k in claves if f" {k} " in t)
            s0, n0 = lat_rango[pid]
            # la latitud citada solo refuerza un toponimo: sola no ubica (no dice la longitud)
            if n and lats and lats[0] <= -s0 and lats[1] >= -n0:
                n += 1
            if n:
                r["ubicacion"][pid] = "alta" if n >= 2 else "media"
        if r.get("puntos"):
            for pid, g in geoms.items():
                if any(Point(x, y).within(g) for x, y in r["puntos"]):
                    r["ubicacion"][pid] = "alta"
        if any(r["id"].startswith(x) for x in NO_UBICAR):
            r["ubicacion"] = {}
        if r["tipo"] == "carta_oficial" and r["ubicacion"]:
            h = carta_con_huella(r, cartas)
            if h:
                r["huella"] = h     # C1 usa la huella real de esa carta, no la cobertura supuesta de una citada
        r.pop("puntos", None)
        r["proyectos"] = sorted(r["ubicacion"])
        ubicadas += bool(r["proyectos"])
    print(f"  {ubicadas} de {len(refs)} referencias ubicadas en algun proyecto")

    inv = {
        "generado": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "fuentes": {"manifest": str(MANIFEST), "visor": str(VISOR), "pdfs": str(PDFS), "andean": str(ANDEAN),
                    "compilaciones": [str(g) for g in COMPILACIONES if g.exists()],
                    "edades_extra": str(EDADES_EXTRA), "yacimientos_extra": str(YACIMIENTOS_EXTRA), "cartas_extra": [c["id"] for c in CARTAS_EXTRA]},
        "cartas": [c for c in cartas if box(*c["bbox"]).intersects(zona.buffer(1.0))],
        "duros": {t: {"campos": d["campos"], "filas": [f for f in d["filas"] if zona.buffer(0.5).contains(Point(f[0], f[1]))]}
                  for t, d in duros.items()},
        "referencias": sorted(refs.values(), key=lambda r: (r["anio"], r["autores"])),
        "andean": andean,
        "toponimos": topo,
    }
    SALIDA.parent.mkdir(parents=True, exist_ok=True)
    SALIDA.write_text(json.dumps(inv, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"-> {SALIDA} ({SALIDA.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
