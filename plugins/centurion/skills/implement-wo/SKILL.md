---
name: implement-wo
description: Implementa una Work Order de Centurion. Usar cuando el usuario pide trabajar en una WO (por ejemplo "hacé la WO-12") o elegir la próxima tarea pendiente, antes de escribir código.
---

# Implementar una Work Order

Las reglas (quién puede reclamar, qué código se puede tocar, TDD, commit) están en las instrucciones del servidor MCP `centurion`. Seguilas; esto es solo el orden de las llamadas.

1. Sin id, elegí con `list_work_orders(status)` (`pending`) y confirmá la elección con el usuario.
2. `claim_work_order(id, assignee)` con `agent:claude-code` o el `dev:<handle>` propio del token. Si ya la tiene otro, avisá y no sigas.
3. `get_work_order_context(id)` antes de escribir código.
4. Implementala con TDD y commiteá con el trailer `Refs: WO-<número>`.
5. Cerrala con la skill `close-wo`.
