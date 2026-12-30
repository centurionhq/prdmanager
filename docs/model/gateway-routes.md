# Rutas y herramientas MCP que la puerta reenvía a Node (WO-1364, SDD-183)

Inventario sobre `main` en `74cf9b05`. Las rutas de la app son relativas a
`/api/app/organizations/{org}/projects/{proyecto}` salvo que empiecen con `/`.

## Lo que sirve la puerta con `PRDM_GATEWAY_ROUTES=1` (apagado por defecto)

Sin la variable, todo esto se reenvía como antes. Se agrega con un `Environment=` de la unit o una línea del `.env`.

| MCP | |
|---|---|
| Métodos | `initialize`, `notifications/initialized`, `ping`, `tools/list`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get` |
| `GET` y `DELETE` | el 405 de `/mcp` y `/mcp/{id}` |
| Herramientas | `get_project`, `get_work_order_context` (sin diseños en el linaje), `triage_feedback`, `get_impacts_paths_drift` |

| HTTP | |
|---|---|
| `POST work-orders/batch` | reclamar y cancelar en lote |
| `POST feedback` | cargar feedback |
| `POST feedback/{id}/dismiss` | descartar con motivo libre |
| `GET media` | capacidades de medios (todas apagadas) |
| `GET /api/app/csrf-token` | token y cookie `_csrf`, que Node acepta |

Lo que listan los métodos MCP (herramientas, recursos, prompt, instrucciones y plantillas) es
`crates/server/shared/mcp.json`, generado desde Node. Si cambia un registro en `packages/mcp`, falla
`rust-shared-mcp`; se regenera con `UPDATE_SHARED=1 npx vitest run rust-shared-mcp`. `tools/list` lista también las
herramientas de diseño, cuyas llamadas siguen yendo a Node.

Comparación con Node: `packages/server/tests/integration/gateway-routes-parity.test.ts` (`test:db`).

Diferencia con Node: en `work-orders/batch`, un cuerpo mal formado responde `invalid body` en lugar de los mensajes
de zod (salvo los de `category` y `reason` obligatorios).

## Lo que sigue en Node

### Colaboración (necesitan el documento vivo)

La rama `feat/prd-050-collab-rs` porta el WebSocket `/collab` y su API interna, **no estas rutas HTTP**: hay que
asignarlas.

- `POST documents/{id}/request-review` y `/archive`
- `POST documents/{id}/versions` y `/versions/{n}/restore`
- `GET documents/{id}/blame`
- `GET` y `POST documents/{id}/comments`, `/{hilo}/replies`, `/resolve`, `/reopen`, `DELETE .../messages/{id}`
- `POST documents/{id}/close` y `/force-close`: escriben `status` en el editor vivo de la feature

### Diseño

Con `PRDM_GATEWAY_DESIGN=1` (apagado por defecto) la puerta sirve (WO-1361):

- Herramientas MCP: `list_designs`, `get_design`, `read_design_file`, `diff_design`, `list_design_comments`,
  `validate_design`, `create_design`, `write_design_file`, `patch_design_file` y `read_design_system` con `design_id`.
- Edición, diapositivas, ajustes, deshacer, rehacer, restaurar, candados, comentarios, vincular a documento,
  `documents/{id}/design-pins` y los sistemas de diseño propios.
- `comments/send` y los trabajos de diseño: lista (con disponibilidad y cuota), ver, cancelar, reintentar y el flujo
  de eventos. El trabajo queda en la cola que toma el worker de Node, con el límite de `PRDM_DESIGN_JOBS_PER_DAY`.
- `load_design_skill` y `read_design_skill_file`.
- El catálogo: tarjetas y detalle, carga y revisión de skills y plantillas propias, guardar como plantilla y hacer uno
  igual.
- Conectores (`connectors` y `designs/{id}/data`; una pantalla que lee las métricas del proyecto va a Node).
- `design-import` (página, repositorio, Figma y captura), con las variables `PRDM_IMPORT_*`. Las credenciales de
  conectores usan `PRDM_CONNECTOR_KEY`, en el mismo formato que Node.

Sigue en Node: **la generación de diseños** (el worker de trabajos, su verificación y crítica, variantes y las
herramientas de diseño del chat), `read_design_system` sin `design_id`, la lista y vista previa de sistemas, exportar,
importar y crear un sistema desde archivos, la vista previa de una plantilla, la vista previa y copiar un diseño (que
solo lo hacen las tarjetas del chat). Los adjuntos van con las rutas del chat.

### Exportación (otro agente)

Trabajos de exportación y `designs/{id}/handoff`. La descarga y el archivo del diseño ya son de la puerta.

### Chat y agente (otro agente)

Conversaciones de Construir (`POST`, `fork`, `messages`, `stop`, `card`, `import-preview`, `discard-copy`, deshacer,
`requirements`, `justification`), `DELETE construir/preferences/{id}`, adjuntos (subir, capturar, borrar), rutas
`documents/{id}/agent*` salvo `GET .../agent/conversation`, y `GET /api/health/turns`.

Con `PRDM_GATEWAY_AGENT=1` y `PRDM_GATEWAY_LIVEDOC=1` la puerta contesta las de Construir. Siguen yendo a Node, aun
con las dos variables, los turnos de diseño: mensajes con un diseño como destino o con un sistema de diseño, los de
una conversación con diseños o sobre un SDD/ADR de un proyecto con diseños, y las respuestas a tarjetas de diseño.

### Con su propia bandera

`/api/auth/*` (`PRDM_GATEWAY_AUTH`); la SPA, `/api/health` y el repositorio de plugins (`PRDM_GATEWAY_STATIC`).

### Reenvíos de respaldo de lo ya portado (sin cambios)

Estas rutas y herramientas son de la puerta, pero todavía dependen de Node en casos puntuales, siempre antes de
escribir nada. Para apagar Node hay que darles respuesta en Rust.

- **Rechazos**: las escrituras de documentos, Work Orders y feedback, sus herramientas MCP, `drift/acknowledge`,
  `impacts-paths/sync`, `governance`, `code-reports`, `import` (proyecto no vacío) y `force-push-overrides`
  devuelven a Node el pedido que rechazarían, para que dé él el error.
- **Documento vivo**: proyectos con Work Orders en colaboración, feedback en colaboración y escrituras que dejan
  campos pendientes en un editor. Las tres rutas nuevas de Work Orders y feedback heredan el primer caso.
- **Diseños**: el contexto de una Work Order con diseños en su linaje (ruta y herramienta MCP).
- **MCP**: lotes JSON-RPC, argumentos o cabeceras fuera de esquema, métodos que Node no declara y una herramienta de
  escritura pedida sin `mcp:write`.

Los límites por minuto se cuentan en cada proceso.
