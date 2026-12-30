# Colaboración en Rust con `yrs`: go/no-go de la fase 4 (WO-1324, WO-1325, SDD-179, PRD-050)

Medido el 2026-12-30 con `@hocuspocus/server` y `@hocuspocus/provider` 4.7.0, `yjs` 13.6.32, `yrs` 0.28.2,
rustc 1.101.0 (fijado en `rust-toolchain.toml`) y Node 24.21.0.

## Veredicto: NO-GO con `yrs` 0.28.2

La subida arregla los cuatro bloqueos de 0.26.0, pero queda uno de la misma clase que el primero: **un solo mensaje
de un cliente tumba el proceso**.

### Bloqueo

`Any::decode` de `yrs` 0.28.2 es recursivo y no limita la profundidad. Un update de 20 KB con 10 000 listas
anidadas desborda la pila de 2 MiB de un hilo de tokio y el proceso termina con `SIGABRT`, igual en depuración que en
release. `catch_unwind` no lo detiene. Reproducido por `/collab` con el proveedor de la app (escenario
`nestedUpdate`): Node cierra ese documento («Reset Connection») y los demás siguen; el prototipo en Rust muere y con
él todos los documentos. En la puerta sería una caída de todo el servicio.

El fuzz aleatorio no lo encuentra: hace falta construirlo. Lo fija `damaged_updates` en el corpus.

### Qué cambiaría el veredicto

Una de estas dos, ninguna implementada:

1. Decodificar, aplicar y leer en hilos con pila grande. Medido en release: con 256 MiB pasa el mensaje de 1 MiB
   (unas 524 000 listas) al decodificar, aplicar y codificar; con 64 MiB no. Faltaría medir depuración, la
   proyección y el `drop`, y fijar el límite de tamaño del mensaje, del que depende la cota.
2. Medir la profundidad del update antes de dárselo a `yrs`, o que `yrs` ponga un límite (cambio en el proyecto de
   origen).

### Los bloqueos de 0.26.0

| Bloqueo con 0.26.0 | Con 0.28.2 |
|---|---|
| Texto que no es UTF-8 aborta el proceso | Se rechaza como error |
| Orden inverso: 87 de 120 historias divergen | 0 de 120, sin nada pendiente |
| Pares sustitutos partidos: 3 de 3 distintos de Yjs | 3 de 3 iguales |
| Recorrido de blame: 89 s en el documento grande | 0,39 s |

### Panics ante updates dañados

De 20 000 updates dañados: **52 panics**, 16 554 errores y 3 394 aceptados en depuración. En release no hay ningún
panic (16 605 errores, 3 395 aceptados): los 52 son comprobaciones de depuración (46 desbordamientos de una suma, 6
aserciones). Quedan contenidos:

- En el corpus, el proceso sigue y otro documento no cambia y se puede seguir editando.
- El prototipo envuelve cada mensaje en `catch_unwind`, descarta la sala y la recarga de lo guardado; ahora guarda
  cada update solo si se aplicó. Enviados los 52 por `/collab`: 52 panics, el proceso sigue y un documento sano
  acepta texto. Fue una prueba puntual, sin guion en el repositorio.

La contención depende de que la compilación desenrolle la pila (`panic = "unwind"`, el valor por defecto).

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
| **Update con 10 000 listas anidadas** | cierra ese documento | **el proceso muere** |

Las tres primeras diferencias son defectos o carreras del servidor Node; el prototipo no los copia. La cuarta es el
bloqueo.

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

`memory_budget` pasa (puerta en reposo: 14 MiB en depuración, 10 MiB en release, presupuesto 20). La puerta todavía
no usa `yrs`, así que esto no mide la colaboración.

## Sin verificar

- Navegador, CodeMirror y el editor de vista previa: los clientes son el proveedor en Node.
- El prototipo no implementa límites (tamaño, tasa, conexiones), revalidación, versiones, restauración, blame ni
  validación en vivo, y guarda en ficheros, no en Postgres. Su autenticación es un sustituto (`role=`).
- Node y Rust a la vez sobre el mismo documento.
- Carga con muchos documentos y clientes.
- Un mensaje dañado o anidado por otras vías que el update (awareness, state vector).
- La suite `db` de Vitest (paridad con la puerta) y las e2e con el toolchain nuevo.

## Cómo repetirlo

```sh
npm ci
cargo test -j 4 -p prdm-server --test collab_corpus -- --nocapture
cargo test -j 4 --release -p prdm-server --test collab_corpus -- --nocapture
cargo test -j 4 --release -p prdm-server --test collab_corpus memory -- --ignored --nocapture

# La batería necesita un Postgres desechable con docker/postgres/init; BORRA sus tablas.
cargo build -j 4 -p prdm-server --example collab_proto
DATABASE_TEST_URL=... DATABASE_TEST_MIGRATION_URL=... \
  node --import tsx --conditions=@prdm/source crates/server/tests/support/collab_battery.mjs
```
