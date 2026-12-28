---
name: close-wo
description: Cierra una Work Order de Centurion, completándola con su commit o cancelándola. Usar cuando el trabajo de una WO ya está commiteado, o cuando una WO no se va a hacer.
---

# Cerrar una Work Order

Las reglas de cierre y cancelación están en las instrucciones del servidor MCP `centurion`. Seguilas; esto es solo el orden de las llamadas.

1. `list_work_orders(status)` para ver en qué estado está. Si trae `landedCommitSha`, el trabajo ya tiene commit.
2. Completar pide una WO en `in_progress` u `out_of_sync`. Si está `pending`, primero `claim_work_order(id, assignee)`.
3. Después del último commit de la WO, cuyo mensaje lleva `Refs: WO-<número>`, tomá el sha con `git rev-parse HEAD` (o el del commit que corresponda).
4. `complete_work_order(id, commit_sha)`, sin esperar CI. El plugin verifica antes el commit en el repositorio local. Ante un rechazo del hook o `commit_rejected`, corregí el trailer o el sha; no canceles la orden.
5. Solo si no existe ningún commit: con el motivo confirmado por el usuario, `archive_work_order(id, category, reason)`, donde `category` es `resuelto_sin_commit`, `descartada` o `duplicada`. Nunca canceles una WO que tiene un commit: si no sabés cuál es, buscalo o preguntá.
