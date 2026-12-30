# Colaboración en Rust con `yrs`: go/no-go de la fase 4 (WO-1324, WO-1325, SDD-179, PRD-050)

Medido el 2026-12-30 con `@hocuspocus/server` y `@hocuspocus/provider` 4.7.0, `yjs` 13.6.32, `yrs` 0.28.2,
rustc 1.101.0 (fijado en `rust-toolchain.toml`) y Node 24.21.0.

## Veredicto: GO condicionado, con `yrs` parcheado y en un proceso aparte

El NO-GO con `yrs` 0.28.2 era una lectura de memoria liberada que un editor podía provocar. Está corregida,
junto con las demás encontradas, en la copia propia `crates/yrs-patched` (ver su `UPSTREAM.md`: causas, un
commit por arreglo y su prueba). Upstream (`main`, 2026-12-22) no las corrige; de él solo se trajo el arreglo
de los updates pendientes. No se ha reportado nada.

**Condiciones**:

1. La colaboración corre en **un proceso Rust aparte** (uno para todos los documentos), no dentro de la puerta.
   `yrs` es código con punteros que han fallado varias veces: horas de fuzzing no demuestran que no quede otro
   fallo, y así una caída o memoria dañada no alcanza a la puerta, a la sesión ni a la autorización. El
   prototipo en reposo ocupa 3,5 MiB (release). No protege un documento de otro dentro del mismo proceso.
2. Se conservan `collab_guard` (rechaza tipos anidados y lo ajeno al esquema) y `catch_unwind` por mensaje.
3. No se actualiza `yrs` sin llevar los arreglos y repetir `fuzz/`.

### La causa del bloqueo

`integrate_item` copiaba el `parent_sub` del vecino derecho cuando el izquierdo no tenía (Yjs no lo hace), y
ese vecino sale del origen derecho, que puede apuntar a otra lista. El elemento quedaba con el padre de una
lista y la clave de otra; una compactación posterior liberaba un bloque que una entrada del mapa seguía
apuntando. Confirmado con AddressSanitizer. Un bloque partido por solaparse con lo ya conocido enlazaba
listas por otro camino.

### Lo que queda sin corregir

- **Modelo de aliasing**: Miri (Stacked y Tree Borrows) marca comportamiento indefinido en el diseño de
  `yrs` (`BranchPtr` se crea desde una referencia compartida y escribe). No se ha visto que se traduzca en un
  fallo; corregirlo es cambiar cómo guarda sus tipos. Sin el modelo de aliasing, Miri pasa las regresiones.
- Un update hostil puede meter un valor dentro del texto; después, borrar ese tramo **desde el servidor**
  (`remove_range`) entra en pánico (en Yjs lanza una excepción). Afecta a restaurar versiones.
- `yrs` integra antes que Yjs lo que llega desordenado: los estados intermedios difieren, el final no.
- Un update hostil puede dejar un estado que al recargarse da otro contenido (ver fuzzing).
- Un elemento que une dos listas se descarta; Yjs lo conserva. Solo lo produce un cliente hostil.

### Fuzzing del `yrs` parcheado

40 minutos en paralelo tras el último arreglo, en 12 núcleos:

| Prueba | Volumen | Resultado |
|---|---|---|
| Updates hostiles bien formados (`fuzz/`, ASan y aserciones) | 2,6 millones | 0 fallos |
| Bytes mutados a partir de updates de Yjs (ASan) | 2,5 millones | 0 fallos |
| Diferencial con Yjs: concurrentes, desordenados, repetidos, fusionados, todos entregados | 471 400 historias | 0 diferencias de contenido; en 5, Yjs se quedó con pendientes hasta recibirlos otra vez |
| Igual, además con updates perdidos | 459 200 historias | difieren (abajo) |
| Guardar y recargar el estado, con updates hostiles (`RELOAD=1`) | 40 min, un proceso | 98 entradas distintas cambian de contenido al recargar |

Las dos últimas filas: con huecos, `yrs` ya muestra lo posterior al hueco y Yjs lo retiene; y un update hostil
puede hacer que lo guardado no se lea igual que lo que hay en memoria. No es corrupción de memoria, pero un
editor malintencionado puede lograr que un documento cambie al recargar el servidor.

### Anidamiento: resuelto en el prototipo

`Any::decode` es recursivo sin límite (20 KB con 10 000 listas terminan en `SIGABRT`), y borrar un tipo anidado
también recurre por nivel (esto segundo, leído en el código; no se reprodujo).
`tests/support/collab_guard.rs` recorre el update, el state vector y el awareness antes que `yrs`, sin recursión:

- Solo deja pasar lo que produce el esquema: elementos borrados, texto y `Any`, en las raíces. Rechaza tipos
  anidados, subdocumentos, embeds, formatos, JSON y binario, sin mirar dentro.
- `Any` y el JSON de awareness, hasta 8 niveles (el esquema usa 1; un cursor, 3).
- Es más estricto que `yrs` (sin bytes sobrantes, enteros ni cuentas fuera de rango), para que no puedan leer dos
  cosas distintas en los mismos bytes.
- Sobre Yjs real no rechaza nada: todos los updates del corpus, 600 de clientes con GC, 120 state vectors y 120
  awareness con cursor. 300 000 entradas aleatorias o dañadas no lo hacen fallar.
- Con 20 000 updates dañados ya no hay ningún panic (antes 52 en depuración): 16 720 rechazos y 3 280 aceptados.

No está en la puerta: la puerta no usa `yrs`.

### Alternativas descartadas

1. Dejar la colaboración en Node: el dueño pide todo el backend en Rust.
2. Un proceso por documento abierto: aísla también un documento de otro, a cambio de supervisión y de perder
   memoria por cada uno. Queda como salida si aparece otro fallo.

### Los bloqueos de 0.26.0

| Bloqueo con 0.26.0 | Con 0.28.2 |
|---|---|
| Texto que no es UTF-8 aborta el proceso | Se rechaza como error |
| Orden inverso: 87 de 120 historias divergen | 0 de 120, sin nada pendiente |
| Pares sustitutos partidos: 3 de 3 distintos de Yjs | 3 de 3 iguales |
| Recorrido de blame: 89 s en el documento grande | 0,39 s |

### Panics

Siguen siendo posibles con updates bien formados: el prototipo envuelve cada mensaje en `catch_unwind`, descarta la
sala y la recarga de lo guardado. La contención depende de que la compilación desenrolle la pila
(`panic = "unwind"`, el valor por defecto) y no cubre nada de lo de arriba.

## Protocolo (WO-1324)

`crates/server/tests/support/collab_battery.mjs` corre los mismos escenarios, con el proveedor real de la app,
contra el servidor Node completo (`buildServer`, Postgres) y contra `crates/server/examples/collab_proto.rs`.

| Escenario | Node | Prototipo Rust |
|---|---|---|
| Sin sesión / origen ajeno | 401 / 403 | igual |
| Editor / lector / ajeno | `read-write` / `readonly` / `permission-denied` | igual |
| Sync, dos clientes, emoji, tipos de frontmatter | converge | igual |
| Stateless del servidor y del cliente | llega a todos / cierra el documento | igual |
| Solo lectura | no se aplica; el contador del lector queda en 2 | igual |
| Cierre por documento (archivar) | el otro documento sigue; el cerrado no vuelve | igual |
| Update rechazado | el cliente no se recupera | igual |
| Reinicio del servidor | reconecta, converge, sin duplicados | igual |
| **Awareness** | **no llega a nadie** | llega, saneado |
| **Cliente solo, en reposo** | **reconecta cada 30 s** | sigue conectado |
| **Contador de cambios sin guardar tras reconectar** | **llega a 0 antes de que se haya aplicado todo** | coincide |
| Update con 10 000 listas anidadas | cierra ese documento | igual (antes el proceso moría) |
| Los tres updates cruzados, en 40 documentos | cierra 5 de 40 | los acepta todos (con la copia parcheada, descartando lo que cruza listas) |

Las tres primeras diferencias son defectos o carreras del servidor Node; el prototipo no los copia. En la última
ningún servidor cayó: **por `/collab` no se llegó a reproducir la caída**, solo que el prototipo aplica los updates.
Con `yrs` 0.28.2 la caída se reproducía llamando a la biblioteca con la misma configuración de documento. No se investigó por qué Node rechaza
5.

### Qué hace hoy Hocuspocus ante un update rechazado

El servidor cierra el documento, no el socket. El proveedor no vuelve a autenticarse: `status` sigue en
`connected`, `synced` pasa a `false` y lo que se escribe queda solo en la copia local. A los 30 s sin recibir nada
reconecta el socket, reenvía el update rechazado, lo vuelven a rechazar, y así indefinidamente. Solo se sale con un
proveedor y un `Y.Doc` nuevos, perdiendo lo no guardado. El comentario de `collab/anti-spoofing.ts` dice que el
proveedor reconecta con un `Y.Doc` nuevo: no es así. Pasa lo mismo al cerrar por documento (revocación,
archivado). Con varios documentos en un socket no hay ni reintento; la app usa un socket por documento.

`use-collab-provider.ts` solo pone `synced` a `true`, nunca a `false`: según el código, la interfaz seguiría
diciendo «Sincronizado» (no comprobado en navegador).

### Defectos de Node encontrados, independientes de esta decisión

1. **Los cursores y la presencia no funcionan.** `MessageReceiver` decodifica cada mensaje en un `Awareness`
   nuevo, que nace con su propio estado `{}`; `collab/awareness.ts` ve dos entradas y las borra todas. Sus tests
   llaman al hook con un `Map` a mano y por eso pasan.
2. En consecuencia, un cliente solo no recibe nada y reconecta cada 30 s.
3. El cliente queda atascado tras un rechazo o un cierre (arriba).

## Corpus cruzado Yjs ↔ `yrs` (WO-1325)

`crates/server/tests/collab_corpus.rs`: 120 historias aleatorias de tres clientes (identificadores por encima de
2³¹ incluidos), 60 pasos cada una.

| Comparación | Diferencias con 0.28.2 |
|---|---|
| Rangos de insert/delete frente a `decodeUpdateRanges` (updates, con huecos, sync step 2) | 0 de 9 415 |
| Proyección a mitad y al final; ediciones de Rust leídas en Yjs | 0 |
| Snapshots en las dos direcciones (restaurar el pasado) | 0 de 600 |
| Posiciones relativas en las dos direcciones, también al final del texto | 0 de 2 400 |
| Blame: ítems del cuerpo (con borrados) y de cada campo | 0 de 120 |
| Entrega en orden inverso | 0 de 120 |
| Bytes de snapshot / estado completo | 554 de 600 / 120 de 120 |

Diferencias que hay que programar:

- **Bytes distintos, mismo contenido**: `yrs` ordena los clientes del delete set y del state vector de otra forma.
  Nada puede comparar ni hashear los bytes.
- `Update::state_vector()` no es el límite superior de un update incremental; se usa `insertions()`.
- La lista de ítems es privada: el cuerpo se recorre con `diff_range` entre dos snapshots, y el ítem de cada campo
  solo se obtiene citándolo (`weak`) en una copia. Funciona, pero es un rodeo sobre API no pensada para esto.

### Documentos grandes

Release, asignador del sistema (la puerta usa jemalloc), media de 10 copias. 512 KiB de texto pegado y luego
editado tecla a tecla.

| Teclas | Estado | Memoria por documento Rust / Yjs | Carga Rust / Yjs | Blame Rust / Yjs |
|---|---|---|---|---|
| 0 | 488 KiB | 0,5 / 0,9 MiB | 0,4 / 1 ms | 86 / 3 ms |
| 200 000 | 1,6 MiB | 11 / 20 MiB | 28 / 69 ms | 0,14 / 0,04 s |
| 1 000 000 | 5,9 MiB | 58 / 91 MiB | 177 / 413 ms | 0,39 / 0,18 s |

Rust usa algo más de la mitad de la memoria de Yjs. El límite de estado de `/collab` es 20 MiB; no se midió a ese
tamaño.

## Toolchain y otras versiones fijadas

`rust-toolchain.toml` fija 1.101.0 solo dentro del repositorio; `rust-version` sube a 1.101. No se probó cuál es la
versión mínima que compila `yrs` 0.28.2. `falkordb` 0.10.5 y `sqlx` 0.8.6 compilan y pasan sus tests sin cambios y
no se han subido. El clippy nuevo obligó a retoques mecánicos en la puerta, a un `allow` en `query.rs` y a permitir
`assert_is_empty`. Cargo 1.101 avisa además de `yrs` y `globset` como dependencias sin usar; no hacen fallar clippy.

Las cifras de carga incluyen el validador. `memory_budget` pasa (puerta en reposo: 14 MiB en depuración, 10 MiB en release, presupuesto 20). La puerta todavía
no usa `yrs`, así que esto no mide la colaboración.

## Construido después (WO-1348, 2026-12-30)

El proceso `prdm-collab` (`crates/server/src/collab`, unit en `crates/server/deploy`): actor y persistencia sobre
el `yrs` parcheado, con la puerta reenviándole `/collab` solo si tiene `PRDM_GATEWAY_COLLAB_UPSTREAM`. No está
habilitado. `tests/collab_process.rs` lo mata sin aviso y lo para con SIGTERM sin perder nada confirmado.

Diferencias con Node, a propósito:

- Un update se aplica a la copia en memoria antes de guardarlo (se confirma y difunde después): así no queda
  guardado uno que `yrs` no pueda aplicar, que impediría volver a cargar el documento.
- Un update sin estructuras ni borrados no deja fila.
- El parche pendiente queda como fila de `system`, en la misma transacción que lo borra.
- Un documento archivado deja de aceptar escrituras en el acto. Quitar un miembro o bajar su rol se nota en la
  revalidación (60 s): Node cierra al momento.

Falta: restaurar versiones, las ediciones del agente y el resto de lo que en Node abre una conexión directa; el
aviso de Node al proceso para revocar en el acto.

## Sin verificar

- Navegador, CodeMirror y el editor de vista previa: los clientes son el proveedor en Node.
- Node y Rust a la vez sobre el mismo documento.
- Carga con muchos documentos y clientes.
- Si la corrupción se puede aprovechar más allá de tumbar el proceso.
- Que no queden fallos: el fuzzing fue de unas horas (ver `crates/yrs-patched/fuzz`).
- El validador no limita las longitudes declaradas (un borrado de 2^32 elementos en pocos bytes). `yrs` ya no
  reserva memoria por ellas.
- La suite `db` de Vitest (paridad con la puerta) y las e2e con el toolchain nuevo.

## Cómo repetirlo

```sh
npm ci
cargo test -j 4 -p prdm-server --test collab_corpus -- --nocapture
cargo test -j 4 -p prdm-server --test collab_guard
cargo test -j 4 --release -p prdm-server --test collab_corpus -- --nocapture
cargo test -j 4 --release -p prdm-server --test collab_corpus memory -- --ignored --nocapture

# `ONLY=crossedOrigins` corre un solo escenario de la batería.
# La batería necesita un Postgres desechable con docker/postgres/init; BORRA sus tablas.
cargo build -j 4 -p prdm-server --example collab_proto
DATABASE_TEST_URL=... DATABASE_TEST_MIGRATION_URL=... \
  node --import tsx --conditions=@prdm/source crates/server/tests/support/collab_battery.mjs
```
