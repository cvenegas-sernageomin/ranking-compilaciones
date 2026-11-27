-- Lo que agrega el equipo. Lo precargado (cartas, referencias, datos duros) NO vive aquí:
-- es el inventario.json versionado de la PWA.
-- Cada fila es un hecho independiente (quién, cuándo) para que dos personas editando a la vez no se pisen.

CREATE TABLE IF NOT EXISTS ajustes (          -- escala, extrapolabilidad, conflictos, geofisica de un proyecto
  pid TEXT NOT NULL, clave TEXT NOT NULL, valor TEXT NOT NULL, autor TEXT, ts TEXT NOT NULL,
  PRIMARY KEY (pid, clave)
);
CREATE TABLE IF NOT EXISTS antecedentes (     -- trabajos agregados a mano, con su rúbrica de calidad
  id TEXT PRIMARY KEY, pid TEXT NOT NULL, datos TEXT NOT NULL, autor TEXT, ts TEXT NOT NULL, borrado INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS descartes (        -- referencias precargadas que el geólogo marca como "no corresponde"
  pid TEXT NOT NULL, ref TEXT NOT NULL, motivo TEXT, autor TEXT, ts TEXT NOT NULL, activo INTEGER DEFAULT 1,
  PRIMARY KEY (pid, ref)
);
CREATE TABLE IF NOT EXISTS perfiles (         -- perfiles de pesos con nombre
  nombre TEXT PRIMARY KEY, pesos TEXT NOT NULL, autor TEXT, ts TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proyectos (        -- proyectos subidos desde la plataforma (KMZ/GeoJSON)
  pid TEXT PRIMARY KEY, feature TEXT NOT NULL, autor TEXT, ts TEXT NOT NULL, borrado INTEGER DEFAULT 0
);
