# FalkorDB 6.4.1 frente a las consultas actuales de Neo4j (WO-1232, ADR-018, PRD-050)

Medido el 2026-12-30 sobre `falkordb/falkordb:6.4.1` (digest `sha256:a3eb21e9…a925d`) en un contenedor desechable
limitado a 1 GB, comparando con `neo4j:2026.08.1-community` + APOC. Sonda: `falkordb-probe.mjs` (retirada con Neo4j en WO-1254; está en el historial de git).

## Veredicto: GO con condiciones

Cada lectura y escritura actual tiene forma de hacerse. Con las reescrituras, las 32 comparaciones de lectura sobre
el mismo snapshot sintético (600 nodos, dos escrituras seguidas) dieron el mismo resultado en ambos motores. La
búsqueda de texto es la excepción: encuentra, pero **ordena distinto**. No es un cambio de driver: las 9 lecturas
del `GraphStore` y la escritura se reescriben, y el esquema y la atomicidad se hacen de otra manera.

Condiciones:

1. **Un grafo por proyecto** y publicación atómica por grafo sombra + `RENAME` (ver abajo).
2. **Configuración obligatoria**, porque los valores de la imagen pierden datos o los truncan:

   | Ajuste | Por defecto en la imagen | Efecto observado | Poner |
   |---|---|---|---|
   | `appendonly` | `no` (RDB periódico) | `kill -9` tras una escritura: el grafo desaparece | `VALKEY_ARGS="--appendonly yes"` (verificado: sobrevive) |
   | `RESULTSET_SIZE` | 10000 | devuelve 10000 filas de 20000 **sin error** | `-1` |
   | `TIMEOUT` | 1000 ms | `Query timed out` en lecturas largas | `TIMEOUT_DEFAULT`/`TIMEOUT_MAX` explícitos |
   | `QUERY_MEM_CAPACITY` | 0 (sin límite) | una sola escritura grande mató el contenedor (OOM, exit 137) | límite (con 256 MB la consulta falla y el servidor sigue) |
   | `BROWSER` | 1 | interfaz web en el puerto 3000 | `0` |
   | autenticación | sin contraseña, `protected-mode no` | cualquiera que llegue al puerto lee y borra | contraseña y puerto no publicado |

3. **Defectos del motor que hay que esquivar** (ambos silenciosos o sorprendentes):
   - Dos comprensiones de patrón con variable de relación en el mismo `RETURN`
     (`[(n)-[r]->(m) | …] + [(n)<-[r]-(m) | …]`) devuelven `[]` en una de ellas, sin error. Probablemente
     [FalkorDB#3004](https://github.com/FalkorDB/FalkorDB/issues/3004), abierto.
   - `UNWIND $ids AS i MATCH (a) WHERE id(a)=i MATCH (a)-[r]->(b)` falla con `Variable i not found`.
4. **Pruebas de equivalencia obligatorias** al portar: el primer defecto solo apareció comparando resultados.
5. Aceptar que el orden de la búsqueda cambia (o reordenar en la aplicación).
6. Aceptar la licencia (SSPL-1.0 o AGPL-3.0).

No hay bloqueantes sin salida. El riesgo principal es la madurez: 6.4.1 se publicó el 2026-12-28, dos días antes de
esta medición, y el motor Rust existe desde 6.0.0 (2026-09-29).

## Consulta por consulta

"Tal cual" = la sentencia de `packages/core/src/graph` ejecutada sin cambios.

| Sentencia | Tal cual | Reescritura que funciona |
|---|---|---|
| `PROJECT_FINGERPRINT_CHECK`, `PROJECT_UPSERT` | sí | — |
| `DELETE_STALE_NODES`, `DELETE_STALE_DERIVED`, `DELETE_EDGES` | sí | — (con grafo sombra sobran) |
| `MERGE_ACTORS`, `MERGE_GOVERNED`, `MERGE_COMMITS`, `MERGE_BELONGS_TO` | sí | — (enviar en tandas) |
| `MERGE_NODES` (`SET n:$(row.label)`) | no: sin etiquetas dinámicas | una sentencia por etiqueta de la lista cerrada |
| `MERGE_EDGES` (`[r:$(e.type)]`) | no: sin tipos dinámicos | una sentencia por tipo |
| `GET_NODE` (`COLLECT { }`) | no | dos `CALL { WITH n OPTIONAL MATCH … RETURN collect(…) }` (no comprensiones, ver condición 3) |
| `SEARCH` (`db.index.fulltext.queryNodes`, Lucene) | no | `db.idx.fulltext.queryNodes('Node', $query)`, sintaxis RediSearch `@project_id:prj_x (a\|b)`; sin `{limit}` |
| `BRANCH` (`apoc.path.subgraphAll`, `apoc.coll.toSet`) | no | recorrido por niveles en la aplicación (`branch()` en la sonda), hasta 2×25 consultas |
| `FULL_GRAPH` (`CALL () { }`) | no | `CALL { }` |
| `LIST_WORK_ORDERS` (`EXISTS { }`, `COLLECT { }`) | no | comprensión de patrón y `OPTIONAL MATCH` + `WITH … ORDER BY` + `collect` |
| `QUERY_WORK_ORDERS` (`CALL () { }`, `EXISTS { }`) | no | `CALL { }` + comprensión; **omitir los filtros nulos** (100k nodos: 9 s con ellos, 28 ms sin ellos) |
| `WORK_ORDER_CONTEXT` (`COLLECT { }`, caminos cuantificados) | no | `CALL { WITH wo … }` y `-[:EVOLVES_FROM*0..25]->` |
| `METRICS_RAW` (`SHORTEST 1`, `EXISTS { }`) | no | vecinos de cada `Feature` y los 25 saltos recorridos en la aplicación; `OPTIONAL MATCH` + `count` |
| `UNTRACED_COMMITS` (`NOT EXISTS { }`) | no | `NOT (c)-[:RESOLVES]->(…)` |
| `CLEAR_PROJECT`, `dropProject` (`CALL (n) { } IN TRANSACTIONS`) | no hay equivalente | `GRAPH.DELETE` del grafo del proyecto |
| `orphanCounts` (`CALL (label)`) | no | `CALL { WITH label … }` |
| `listProjects`, `claimProject`, borrado de `Project` | sí | con un grafo por proyecto, `listProjects` recorre `GRAPH.LIST` |
| Migraciones: `CREATE CONSTRAINT` | no | comando `GRAPH.CONSTRAINT CREATE … UNIQUE` (admite compuestas; asíncrono; exige índice antes) |
| Migraciones: índices con nombre, `IF NOT EXISTS`, `DROP …` | no | `CREATE INDEX FOR (n:L) ON (n.p)` sin nombre; repetirlo da error |
| Migraciones: `CREATE FULLTEXT INDEX node_text_v2` | no | `CREATE FULLTEXT INDEX FOR (n:Node) ON (…) OPTIONS {stopwords: []}` |
| `legacyV1Applied` (`SHOW CONSTRAINTS`), `db.awaitIndexes` | no | `CALL db.constraints()` / `CALL db.indexes()` y esperar `OPERATIONAL` |
| `SchemaMigration` (leer y grabar) | sí | las migraciones v1/v2 no se portan: el grafo es derivado (`prdm sync`) |

Fuera de `graph/`: `graph-model.test.ts` y `graph-migrations.test.ts` usan `SHOW CONSTRAINTS/INDEXES`;
`scripts/test-workers.mjs` y `scripts/check-test-services.mjs` usan el driver de Neo4j.

Diferencias de comportamiento a tener presentes:

- **Sin índices por `project_id`.** Con un grafo por proyecto no filtran nada y el planificador los elige igual:
  publicar 100k nodos tardaba 134 s; sin ellos, 10 s. Las constraints pasan a ser de una propiedad.
- **Longitud variable enumera caminos.** En un DAG con rombos (50 nodos, profundidad 25) `*1..25` + `DISTINCT` tardó
  6,4 s. Afecta a `WORK_ORDER_CONTEXT` solo si `EVOLVES_FROM` deja de ser casi un árbol. Por eso `BRANCH` no lo usa.
- `=~` busca coincidencia parcial (Neo4j exige completa); el patrón actual ya está anclado con `^…$`.
- El cliente `falkordb` interpola los parámetros en el texto: escapa las cadenas (comillas, `\` y saltos de línea
  volvieron intactos), pero **no las claves de los mapas** (deben venir siempre de código), rechaza `undefined` y el
  carácter NUL hace fallar la consulta (hay que filtrarlo de los documentos).
- Texto completo: `OR` es `|`; puntuación TFIDF y _stemming_ en inglés. Sin plegado de acentos (igual que hoy:
  `migracion` no encontró `migración` en ninguno). En datos sintéticos, con 100 resultados pedidos coincidieron
  29–41 y casi ninguno del top 10; con vocabulario aleatorio esto no mide relevancia real.

## Reemplazo atómico del grafo de un proyecto

Hoy es una transacción con unas 11 sentencias. FalkorDB no tiene transacciones de varias consultas.

| Opción | Resultado demostrado |
|---|---|
| Una sola consulta | Atómica: un error a mitad (constraint) deshizo también el borrado previo. No sirve para toda la escritura (etiquetas y tipos fijos, tandas). |
| `MULTI`/`EXEC` | **No atómica ante errores**: se aplicó el borrado y falló la inserción; el grafo quedó vacío. |
| **Grafo sombra + `RENAME`** | Elegida. |

Procedimiento: crear `prdm:{<proyecto>}:tmp:<id>` con índices y constraints, escribir el snapshot entero y
`RENAME` sobre `prdm:{<proyecto>}`. Observado:

- Un lector concurrente vio solo el grafo viejo (55 lecturas, 1020 nodos) o el nuevo (1071 lecturas, 1530 nodos).
- Un fallo simulado a mitad de la escritura dejó el grafo vivo intacto (se borra el temporal).
- Índices, constraints y texto completo siguen funcionando tras el `RENAME`.
- Una lectura larga en vuelo durante el `RENAME` terminó sobre el grafo viejo.
- `WATCH` sobre la clave viva + `MULTI RENAME EXEC` abortó (`WatchError`) ante una escritura ajena: sirve de cerrojo
  optimista entre dos publicaciones.

A resolver al implementar: comprobar `root_fingerprint` contra el grafo **vivo** antes de construir el temporal;
limpiar temporales huérfanos; `claimProject` compite con una publicación en curso (cubrirlo con el `WATCH`);
`BRANCH` hace varias consultas y puede mezclar versiones si hay un `RENAME` entre niveles. `GRAPH.COPY` no se usa:
bloquea el hilo principal ([#4049](https://github.com/FalkorDB/FalkorDB/issues/4049)).

## Motor, versión y licencia

- **Es el motor Rust:** `falkordb.so` (módulo `graph` versión 60401) contiene rutas `graph/src/runtime/*.rs`,
  `src/module_init.rs` y `rustc version`; GraphBLAS sigue siendo C. Las notas de
  [v6.0.0](https://github.com/FalkorDB/FalkorDB/releases/tag/v6.0.0) dicen que es el primer motor Rust y reemplaza al C.
- **Estabilidad:** [v6.4.1](https://github.com/FalkorDB/FalkorDB/releases/tag/v6.4.1) es una release normal (no
  _prerelease_) de corrección, con arreglos de caídas del servidor. No encontré una declaración literal de "estable".
  Corre sobre Valkey 9.2.2 (`valkey_release_stage:ga`).
- **Licencia** (`/usr/local/share/licenses/falkordb/LICENSE` en la imagen): "Unless otherwise noted, FalkorDB is
  dual-licensed under either: The Server Side Public License, version 1 (SSPL-1.0) […] The GNU Affero General Public
  License, version 3 (AGPL-3.0-only). You may choose either license." Ambas tienen obligaciones si se ofrece como
  servicio; conviene revisión legal antes del SaaS.

## Memoria y latencia

Grafo sintético con la forma del nuestro (≈2,2 aristas por nodo, ~53 % documentos con cuerpo de 2,5 KB), AOF
activado, `BROWSER=0`. "docker" es `docker stats`; "RSS" es `INFO memory`.

| | vacío | 1k | 10k | 100k |
|---|---|---|---|---|
| docker | 10 MiB (70 MiB con browser) | 31 MiB | 151 MiB | 504 MiB |
| RSS | 30 MB | 52 MB | 164 MB | 553 MB |
| pico docker tras republicar | — | 48 MiB | 206 MiB | **797–812 MiB** |

El Neo4j desechable de comparación ocupaba 980 MiB con un grafo de 600 nodos (heap máximo 768 MB).
Publicar con sombra necesita sitio para dos copias: a 100k, 1 GB queda justo.

| Latencia p50 | 1k | 10k | 100k |
|---|---|---|---|
| Publicar el snapshot entero | 0,1 s | 0,9 s | 10 s |
| `BRANCH` desde la raíz (901 / 8599 / 85159 nodos) | 16 ms | 101 ms | 1,3 s |
| `BRANCH` de una WO | 3 ms | 2 ms | 3 ms |
| `FULL_GRAPH` | 9 ms | 85 ms | 1,1 s |
| `SEARCH` | 1 ms | 6 ms | 69 ms |
| `GET_NODE` | 0,5 ms | 0,5 ms | 8 ms |
| `WORK_ORDER_CONTEXT` | 1 ms | 4 ms | 37 ms |
| `QUERY_WORK_ORDERS` | 1 ms | 5 ms | 28 ms |
| `QUERY_WORK_ORDERS` con texto `q` | 11 ms | 116 ms | **4,4 s** |
| `METRICS_RAW` | 2 ms | 19 ms | 270 ms |
| `UNTRACED_COMMITS` | 3 ms | 19 ms | 203 ms |

No medido: concurrencia sostenida, réplicas, restauración desde backup, latencias de Neo4j a estos tamaños ni datos
reales del proyecto (los datos son sintéticos).
