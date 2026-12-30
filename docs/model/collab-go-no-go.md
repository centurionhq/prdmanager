# Colaboración en Rust con `yrs`: go/no-go de la fase 4 (WO-1324, WO-1325, SDD-179, PRD-050)

Medido el 2026-12-30 con `@hocuspocus/server` y `@hocuspocus/provider` 4.7.0, `yjs` 13.6.32, `yrs` 0.26.0,
rustc 1.91.1 y Node 24.21.0.

## Veredicto: NO-GO con `yrs` 0.26.0

El protocolo de `/collab` se puede reproducir en Rust. El motor CRDT fijado no sirve: un solo mensaje de un cliente
puede tumbar el proceso, y en dos casos el documento de Rust queda distinto del de Yjs sin ningún error.

### Bloqueos

1. **Un cliente tumba el proceso.** `yrs` 0.26.0 lee las cadenas de la red sin validar UTF-8
   (`from_utf8_unchecked`, `encoding/read.rs:137`). Un update bien formado con texto que no es UTF-8 aborta el
   proceso en compilación de depuración; en release es comportamiento indefinido (no medido: no hay forma de
   medirlo). El fuzz de 20 000 updates dañados también aborta. `catch_unwind` no lo detiene. En una puerta que
   atiende todos los proyectos, es una caída de todo el servicio.
2. **Divergencia con entrega fuera de orden.** Aplicando los mismos updates en orden inverso, 87 de 120 historias
   terminan con otro cuerpo (4 también con otro frontmatter), sin nada pendiente. En 5, volver a recibir el estado
   completo no las arregla. Yjs converge en las 120. En orden causal, `yrs` coincide en las 120.
3. **Pares sustitutos partidos.** Si un update corta un emoji por la mitad, Yjs deja `U+FFFD` y `yrs` aplica otra
   cosa: en «borrar media pareja» de `a😀b`, Yjs da `a�b` y `yrs` da `a😀` (borró la `b`). Los 3 casos difieren. La
   app puede producirlo: `commonEnds` de `collab/undo-agent-edit.ts` no respeta los pares (leído en el código, no
   ejecutado por la ruta).
4. **Blame cuadrático.** El recorrido del cuerpo que necesita `computeBlame` solo se puede hacer por
   `diff_range`, y tarda 89 s en el documento grande (tabla de abajo); Yjs tarda 0,2 s.

### Qué cambiaría el veredicto

`yrs` 0.28.2 corrige los cuatro, medido con el mismo corpus: 0 diferencias en orden inverso, 3 de 3 pares iguales,
el fuzz termina (52 panics, 16 554 errores y 3 394 aceptados de 20 000) y el recorrido de blame baja a 0,53 s.

**No compila con rustc 1.91.1** (usa `if let` en guardas de `match`). Para medirlo se compiló con
`RUSTC_BOOTSTRAP=1`, que no es una forma válida de construir el producto. Condiciones para volver a decidir:

1. Subir el toolchain a uno donde `if let` en guardas sea estable (creemos que 1.95; no verificado aquí) y usar
   `yrs` 0.28.x. Cambia la API (`Any::Number`, desaparece `Any::BigInt`): hay que tocar código y tests.
2. Envolver cada `apply_update` en `catch_unwind` y descartar la sala y recargarla si salta: quedan 52 panics.
3. Repetir `cargo test -p prdm-server --test collab_corpus`. Sus aserciones fijan hoy los defectos, así que
   fallarán y habrá que invertirlas.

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
| **Contador de cambios sin guardar tras reconectar** | **llega a 0 antes de que se haya aplicado todo** (3 de 3) | coincide (3 de 3) |

Las tres diferencias son defectos o carreras del servidor Node; el prototipo no los copia.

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

| Comparación | Diferencias con 0.26.0 |
|---|---|
| Rangos de insert/delete frente a `decodeUpdateRanges` (updates, con huecos, sync step 2) | 0 de 9 415 |
| Proyección a mitad y al final; ediciones de Rust leídas en Yjs | 0 |
| Snapshots en las dos direcciones (restaurar el pasado) | 0 de 600 |
| Posiciones relativas en las dos direcciones | 0 de 2 400, con el arreglo de abajo |
| Blame: ítems del cuerpo (con borrados) y de cada campo | 0 de 120 |
| Bytes de snapshot / estado completo | 485 de 600 / 119 de 120 |
| Entrega en orden inverso | 87 de 120 (bloqueo 2) |

Diferencias que hay que programar, aun con 0.28:

- **Bytes distintos, mismo contenido**: `yrs` ordena los clientes del delete set y del state vector de otra forma.
  Nada puede comparar ni hashear los bytes.
- `Update::state_vector()` no es el límite superior de un update incremental; se usa `insertions()`.
- En 0.26.0, `sticky_index` al final del texto devuelve `None` (630 de 2 400); con el ancla al tipo `body` los bytes
  salen idénticos a los de Yjs. 0.28.2 ya lo hace solo.
- La lista de ítems es privada: el cuerpo se recorre con `diff_range` entre dos snapshots, y el ítem de cada campo
  solo se obtiene citándolo (`weak`) en una copia. Funciona, pero es un rodeo sobre API no pensada para esto.

### Documentos grandes

Release sin LTO, asignador del sistema (la puerta usa jemalloc), media de 10 copias. 512 KiB de texto pegado y luego
editado tecla a tecla.

| Teclas | Estado | Memoria por documento Rust / Yjs | Carga Rust / Yjs | Blame 0.26 / 0.28 / Yjs |
|---|---|---|---|---|
| 0 | 488 KiB | 0,5 / 0,9 MiB | 0,6 / 1 ms | 0,09 / 0,11 s / 4 ms |
| 200 000 | 1,6 MiB | 11 / 19 MiB | 27 / 58 ms | 3,5 / 0,18 s / 30 ms |
| 1 000 000 | 5,9 MiB | 55 / 91 MiB | 177 / 449 ms | 89 / 0,53 s / 0,19 s |

Rust usa algo más de la mitad de la memoria de Yjs. El límite de estado de `/collab` es 20 MiB; no se midió a ese
tamaño.

## Sin verificar

- Navegador, CodeMirror y el editor de vista previa: los clientes son el proveedor en Node.
- El prototipo no implementa límites (tamaño, tasa, conexiones), revalidación, versiones, restauración, blame ni
  validación en vivo, y guarda en ficheros, no en Postgres. Su autenticación es un sustituto (`role=`).
- Node y Rust a la vez sobre el mismo documento.
- Carga con muchos documentos y clientes.
- `yrs` 0.28.2 solo con el corpus, no con la batería de protocolo.

## Cómo repetirlo

```sh
npm ci
cargo test -j 4 -p prdm-server --test collab_corpus -- --nocapture
cargo test -j 4 --release -p prdm-server --test collab_corpus memory -- --ignored --nocapture

# La batería necesita un Postgres desechable con docker/postgres/init; BORRA sus tablas.
cargo build -j 4 -p prdm-server --example collab_proto
DATABASE_TEST_URL=... DATABASE_TEST_MIGRATION_URL=... \
  node --import tsx --conditions=@prdm/source crates/server/tests/support/collab_battery.mjs
```
