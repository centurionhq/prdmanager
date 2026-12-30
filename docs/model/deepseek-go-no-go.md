# DeepSeek en Rust: go/no-go (WO-1359)

## Veredicto

**GO.** Todo lo que el cliente DeepSeek y el bucle del agente hacen en el cable se puede hacer en Rust con las
dependencias que `crates/server` ya tiene.

El prototipo de esta prueba ya no existe: desde WO-1363 la biblioteca es `crates/agent` (todavía sin usar en
el gateway) y la comparación contra Node vive en `crates/agent/tests/differential/`. Lo que sigue describe la
prueba como se hizo.

Alcance de la prueba: un servidor falso local con respuestas guionadas, al que hablan el cliente y el bucle
de Node (los reales, de `packages/server`) y el prototipo Rust. No se llamó a la API real ni se usó una clave.

```bash
npm ci
cargo test -p prdm-agent --test differential
```

## Qué se comparó

En cada escenario se compara lo que cada lado le envió al proveedor (método, ruta, `Authorization`,
`Content-Type` y el cuerpo **byte a byte**, salvo la etiqueta aleatoria del cercado) y los eventos que le
entregó a quien lo llama.

| Capacidad | Escenarios | Resultado |
|---|---|---|
| Petición | imágenes, `reasoning_content`, `tool_calls`, `reasoning_effort`, sin herramientas, escapes JSON | igual, byte a byte |
| Streaming | SSE partido de a 1 y 7 bytes, `\r\n`, `\r`, comentarios keep-alive, `data:` en dos líneas, sin `[DONE]`, evento sin cerrar, 200 que no es SSE | igual |
| Razonamiento | texto y `chars` | igual si `chars` cuenta unidades UTF-16, como `.length` |
| Tool calls | fragmentados, intercalados entre varios índices, cortados por `length` | igual |
| Uso | tokens, caché y razonamiento | igual |
| Markup filtrado en el texto | entero, partido en tres deltas, falsa alarma, seguido de una llamada real | igual |
| Errores | 400, 401, 402 (mensaje de saldo), 404, 422, error dentro del stream, `event: error`, JSON roto, chunk sin `choices`, corte a mitad | igual |
| Reintentos | uno solo: 408, 409, 429, 5xx, conexión caída antes de responder; `x-should-retry`; `retry-after-ms`, `retry-after` en segundos y como fecha; espera por defecto | igual |
| Cancelación | antes de llamar, esperando cabeceras, esperando el reintento, a mitad del stream | ver diferencias 1 y 2 |
| Bucle | ida y vuelta de herramientas, corte y continuación, turno sin presupuesto, error en la segunda llamada, aborto entre herramientas | iguales peticiones, eventos, mensajes persistidos y motivo de fin |

## Diferencias y cosas a decidir al portar

1. **Aborto a mitad del stream.** El cliente de Node no dice `aborted`: el SDK termina el stream en silencio
   y `consumeStream` cierra con `done: stop`, entregando además el tool call a medias. El bucle lo tapa porque
   mira la señal. El prototipo dice `aborted` y no entrega la llamada cortada. Recomendación: quedarse con lo
   de Rust. Los que consumen `streamChat` sin pasar por el bucle (`review-document.ts`,
   `research/run-research.ts`, `design/generate-job.ts`) conviene revisarlos en Node; no se hizo acá.
2. **Aborto durante la espera de un reintento.** El SDK duerme toda la espera antes de enterarse (leído en su
   código, no medido); Rust corta en el acto. Los eventos son los mismos.
3. **Surrogate suelto.** Si el proveedor partiera un emoji en dos escapes `\uD83D` / `\uDE00` en dos chunks,
   Node los une y `serde_json` rechaza el chunk: el turno terminaría en `llm_error`. No sabemos si DeepSeek
   lo hace alguna vez. Antes de producción hay que tolerarlo (leer esas cadenas como bytes, o reparar el
   escape y juntar las mitades).
4. **Argumentos inválidos de una herramienta.** El texto del error que lee el modelo sale de zod
   (`describeSchemaFailure`). En Rust va a ser otro salvo que se copie a mano. No se prototipó.
5. **Esquemas de las herramientas.** El JSON Schema de `tools[]` lo genera zod. El prototipo lo recibe hecho.
   El porte tiene que generarlo o congelarlo, y cualquier diferencia cambia el prefijo que el proveedor
   cachea.
6. **Plazos.** Node tiene tres (10 minutos del SDK, 300 s de cabeceras y 300 s de inactividad de `fetch`); el
   prototipo usa 300 s para cabeceras e inactividad. Solo se probó, en Rust y con un plazo corto, que un
   stream mudo termina en error.

Diferencias menores, sin escenario: Node conserva un campo de uso que llegue como `null` y Rust lo omite;
`parseFloat` acepta `"20abc"` en `retry-after` y Rust no; el prototipo no manda las cabeceras `x-stainless-*`
ni el `User-Agent` del SDK.

## Qué no cubre

- La API real de DeepSeek: TLS, HTTP/2, proxies, el formato verdadero de sus chunks y errores.
- Lo que el bucle hace sobre el historial sin tocar el protocolo: ventana de reenvío, resumen, elisión de
  resultados viejos, verificación, estimación de cuota y puntos de guardado. Son transformaciones puras; se
  portan con sus propios tests.
- Cuota, persistencia, el SSE hacia el navegador y las herramientas reales.
- Los logs: el porte tiene que mantener la regla de no registrar clave, contenido ni razonamiento.
- Rendimiento y memoria.

## Para la implementación

El prototipo confirma que alcanzan `reqwest` (stream), `tokio`, `serde_json` con `preserve_order` y un
decodificador SSE propio de unas 50 líneas. Al pasarlo a producción: un `reqwest::Client` compartido (el
prototipo crea uno por llamada), un canal de eventos en lugar del callback, errores con causa registrada y
redactada, y el caso 3 resuelto.

## Estado en `crates/agent` (WO-1363)

- Diferencia 1: el aborto informa `aborted`, conserva el texto ya recibido y no entrega la llamada cortada.
  Node no se cambió.
- Diferencia 3: las dos mitades de un emoji se juntan (texto, razonamiento y argumentos); una mitad sola se
  lee como U+FFFD.
- Diferencia nueva: el resumen de la ventana corta cada pedido anterior a 200 unidades; si el corte cae en
  medio de un emoji, Node manda la mitad y Rust la omite.
- Los argumentos de cada herramienta los valida quien implementa `Tools`, con su propio mensaje de error
  (diferencias 4 y 5 siguen abiertas).
