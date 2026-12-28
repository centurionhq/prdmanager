---
name: new-initiative
description: Abre una iniciativa en Centurion, desde el caso de negocio hasta las Work Orders. Usar cuando aparece una idea, un problema o una funcionalidad que todavía no tiene Work Order.
---

# Nueva iniciativa

Las reglas de cada paso (gates, secciones, roles) están en las instrucciones del servidor MCP `centurion`. Seguilas; esto es solo el orden de las llamadas.

1. Buscá si ya existe: `search_nodes(query)` y `get_node(id)` sobre lo que aparezca. Si ya está, seguí desde el documento existente.
2. El caso de negocio (BC) se justifica con `justified_by`. Si no hay un FB o ART que lo respalde, registrá el pedido con las palabras del usuario: `submit_feedback(text, source)`.
3. BC: `create_document(kind, title, fields, body)` con `justified_by` en `fields` y en `body` las secciones `## Problema`, `## Impacto esperado`, `## Métrica de éxito` y `## Costo estimado`.
4. Mostrale el documento al usuario y, con su aprobación, `publish_document(id, version_id, content_hash)`: son `latestVersion.id` y `latestVersion.contentHash` de la última respuesta. Si la publicación lo rechaza, corregí con `update_document(id, fields, body)` y publicá con la versión nueva.
5. PRD (el BC publicado va en `justified_by`) y, si hace falta, FR (el BC y el PRD): mismo ciclo de crear y publicar.
6. Diseño (SDD o ADR): mismo ciclo, con `architects` e `impacts_paths` en `fields` y una sección `## Tareas` con checkboxes en `body`. Publicarlo genera las WO.
7. Comprobalas con `list_work_orders(blueprint_id)`. Si falta alguna porque el checklist cambió, `generate_work_orders(blueprint_id)`.

Para implementar una de esas WO, usá la skill `implement-wo`.
