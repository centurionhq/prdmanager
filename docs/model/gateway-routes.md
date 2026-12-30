# Rutas y herramientas MCP que la puerta reenvía a Node (WO-1364, SDD-183)

Inventario sobre `main` en `74cf9b05`. Las rutas de la app son relativas a
`/api/app/organizations/{org}/projects/{proyecto}` salvo que empiecen con `/`.

## Lo que sirve la puerta con `PRDM_GATEWAY_ROUTES=1` (apagado por defecto)

Sin la variable, todo esto se reenvía como antes. Se agrega con un `Environment=` de la unit o una línea del `.env`.

| MCP | |
|---|---|
| Métodos | `initialize`, `notifications/initialized`, `ping`, `tools/list`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get` |
| `GET` y `DELETE` | el 405 de `/mcp` y `/mcp/{id}` |
| Herramientas | `get_project`, `get_work_order_context` (con el índice de diseños del linaje), `triage_feedback`, `get_impacts_paths_drift` |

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

Comprobado sobre las rutas de Node con todas las banderas encendidas y un upstream que anota lo que recibe: en el
camino de éxito la puerta contesta todo. Las banderas: `PRDM_GATEWAY_AUTH`, `_STATIC`, `_HEALTH`, `_ROUTES`,
`_DESIGN`, `_EXPORTS`, `_LIVEDOC` (con `PRDM_GATEWAY_COLLAB_INTERNAL_URL` y `PRDM_COLLAB_INTERNAL_SECRET`),
`_AGENT`, `_PREVIEW_LISTEN`, `_COLLAB_UPSTREAM`, `PRDM_RUST_DESIGN_TURNS=1` y
`PRDM_RUST_JOB_LANES=design,export,video`.

`PRDM_GATEWAY_HEALTH=1` (necesita `PRDM_GATEWAY_STATIC=1`): la puerta contesta `GET /api/health` y
`/api/health/turns` por sí misma. Sin la variable, la salud sigue siendo la de Node.

### Reenvíos de respaldo de lo ya portado

Estas rutas y herramientas son de la puerta, pero todavía dependen de Node en casos puntuales, siempre antes de
escribir nada. Con Node apagado responden `502` en lugar del error que daba Node.

- **Rechazos**: las escrituras de documentos, Work Orders y feedback y sus herramientas MCP, `design-pins`,
  `design-import`, `design-systems`, el catálogo, los conectores, `drift/acknowledge`, `impacts-paths/sync`,
  `governance`, `code-reports`, `import` (proyecto no vacío) y `force-push-overrides` devuelven a Node el pedido que
  rechazarían, para que dé él el error. También la sincronización y sus rechazos.
- **MCP**: un pedido sin credenciales, lotes JSON-RPC, argumentos o cabeceras fuera de esquema, métodos que Node no
  declara y una herramienta de escritura pedida sin `mcp:write`.
- **Casos raros**: campos de borrador con números no enteros u objetos, YAML inusual en `import` y escrituras sobre
  el documento vivo sin la URL interna de colaboración.

Los límites por minuto se cuentan en cada proceso.
