# Borrar `packages/server`: qué se pierde y qué falta antes (PRD-050, WO-1367)

Este inventario cubre lo operativo. Las rutas HTTP las portan otras órdenes de trabajo y no se listan acá.

## Comandos nuevos de `prdm-server`

Se corren desde el checkout en uso, con `target/release/prdm-server`. No leen `.env` por su cuenta: con
`--env-file .env` (antes del comando) toman de ahí lo que el entorno no defina, como `node --env-file`.

| Antes | Ahora | Variables |
|---|---|---|
| `npm run db:migrate` (drizzle-kit) | `migrate`, `migrate --status` | `DATABASE_MIGRATION_URL` |
| `npm run graph:rebuild` | `graph-rebuild` | `DATABASE_URL`, `FALKORDB_PASSWORD`, `FALKORDB_HOST`, `PRDM_FALKORDB_PORT`, `FALKORDB_GRAPH_NAMESPACE` |
| `npm run collab:owner` | `collab-owner [status\|node\|rust]` | `DATABASE_MIGRATION_URL` |
| `npm run bootstrap-superadmin --workspace=@prdm/server` | `bootstrap-superadmin [--additional]` (ya existía) | `DATABASE_MIGRATION_URL`, `BETTER_AUTH_SECRET` |
| `scripts/smoke-check.mjs` | `smoke-check` | `PRDM_SERVER_PORT` |
| `scripts/deploy.mjs` | `deploy` | `PRDM_SERVICE_NAME`, `PRDM_INTEGRATION_BRANCH`, `PRDM_ALLOW_DIRTY_START` |
| `scripts/rollback.mjs <sha>` | `rollback <sha>` | las de `deploy` |
| `scripts/expose-tailnet.mjs` | `expose-tailnet [--dry-run\|--revert]` | el `.env` que reescribe; `PRDM_SERVICE_NAME` |

- `migrate` usa la misma tabla (`drizzle.__drizzle_migrations`), los mismos hashes y el mismo criterio que
  drizzle-kit: aplica las entradas del journal más nuevas que la última registrada, en una transacción. Las
  migraciones van dentro del binario: tras agregar una hay que recompilar.
- `deploy` compila el TypeScript, la app y el binario, reinicia `prdm-collab` si está activo y después
  `prdm-server.service`. No migra, como antes. Hasta el corte, la unit de Node se sigue llamando así y la puerta es
  `prdm-gateway.service`: seguir usando `deploy.mjs` mientras Node exista.
- `expose-tailnet` lee y escribe el mismo archivo de estado que el script, así que puede revertir lo que aquel
  publicó.

Tareas de arranque y de apagado:

| Node (`main.ts`) | Rust |
|---|---|
| Quitar membresías de superadmin sueltas | `startup`, solo con `PRDM_GATEWAY_AUTH=1` |
| Repositorio de plugins | al armar el router, con `PRDM_GATEWAY_STATIC=1` |
| Fallar el arranque sin FalkorDB | no: conecta en el primer uso |
| Fallar si Rust es dueño sin `PRDM_COLLAB_INTERNAL_SECRET` | no aplica sin Node |
| Terminar los turnos del agente | `drain_turns` |
| Devolver a la cola los trabajos en curso | `jobs::stop_background` (nuevo en esta WO) |

## Lo que no hay que portar

- Outbox de correo: no existe. El correo se envía en el momento.
- Backups: el repositorio no tiene ninguno, ni antes ni ahora. Es una carencia aparte.
- Limpiezas periódicas: Node no tenía temporizadores. La purga de exports vencidos y la de `verification` ya están
  en Rust. `oidc_used_jtis` no se limpiaba en ninguno de los dos.

## Antes de borrar

Cada punto rompe algo si se borra el paquete sin resolverlo.

### Instalación y datos

- [ ] Todas las rutas servidas en Rust con sus flags (`PRDM_GATEWAY_*`, `PRDM_RUST_JOB_LANES`) y sin proxy a Node.
- [ ] `collab-owner rust` en la instalación existente. Una instalación nueva hecha con `prdm-server migrate` ya
      queda en `rust` (no tenía ninguna migración registrada); una que ya se migró alguna vez conserva su dueño. La
      migración 0113 sigue dejando `node`, que es lo que necesitan `npm run db:migrate` y las pruebas de Node.
- [ ] Borrar `scripts/collab-cutover.sh`, `crates/server/deploy/cutover.sh` y
      `prdm-server-behind-gateway.conf.template`, con sus documentos: solo sirven para convivir con Node.
- [ ] Unit: el proceso Rust pasa a llamarse `prdm-server.service` (a partir de `prdm-gateway.service.template`, en
      `127.0.0.1:4601`, sin upstream). `CLAUDE.md`, el loop RSI, `deploy` y `expose-tailnet` usan ese nombre.
      Desaparecen `prdm-gateway.service` y los drop-ins `*.service.d/{collab,livedoc,gateway}.conf`.
- [ ] Vista previa de diseños: `expose-tailnet` publica `PRDM_PREVIEW_PORT` (4602), que hoy abre Node. El proceso
      Rust tiene que escuchar ahí (`PRDM_GATEWAY_PREVIEW_LISTEN`) y servir todo lo que hoy le pide a Node.
- [ ] Variables que solo lee Node: `PRDM_DATABASE_MAX_CONNECTIONS` (Rust usa 10), `PRDM_DESIGN_RENDERER` y
      `PRDM_DESIGN_RENDERER_BROWSER`.
- [x] Imagen de contenedor: `crates/server/Dockerfile` (binarios `prdm-server` y `prdm-collab`,
      `packages/app/dist` y `plugins/` con su git). No lleva navegador: aislarlo necesita bubblewrap y systemd de
      usuario, así que los exports a imagen quedan deshabilitados. La etapa que compila la app usa Node y
      `npm run build`, que hoy incluye `packages/server`.

### Migraciones

- [ ] `packages/db` puede borrarse solo después de mover `migrations/` (sin tocar los archivos) a `crates/server` y
      actualizar `build.rs`, `ops/migrate.rs` y `tests/support/postgres.rs`.
- [ ] Sin drizzle-kit no hay generación desde el esquema: cada migración nueva se escribe a mano y se agrega a
      `meta/_journal.json` con un `when` mayor que el anterior (lo comprueba un test de `ops/migrate.rs`).
- [ ] `packages/testkit` migra las bases de prueba con `@prdm/db`: pasar a `prdm-server migrate` o quitarlo.
- [ ] Scripts de `package.json`: `server`, `dev`, `graph:rebuild`, `collab:owner`, `db:migrate`. `README.md` los
      documenta.

### Pruebas, hooks y CI

- [x] `pre-push` corre los tests de Rust con base que cubren lo que cambió (`scripts/run-rust-db-tests.mjs`), y
      las suites `gateway-*` solo mientras existan.
- [ ] `engine`, `graph`, `public_site`, `auth_shared` y `design_routes` (en `crates/server/tests`) comparan con el
      código de `packages/server`. `run-rust-db-tests.mjs` los saltea cuando el paquete no está: al borrarlo,
      quitar esas comparaciones y conservar lo que no dependa de Node.
- [ ] El e2e de Playwright vive en `packages/server/tests/e2e` y levanta el servidor Node
      (`run-db-tests.mjs e2e`). Moverlo y apuntarlo a `prdm-server`.
- [ ] Mover, no borrar, los tests de `tests/unit` que prueban cosas que se quedan: `centurion-plugin-*`, `plugin-git*`,
      `build-plugin-repo`, `pre-commit-hook`, `pre-push-hook`, `rsi-*`, `test-workers`, `memory-*`, `collab-cutover`.
      Los de `deploy-script`, `rollback-script`, `smoke-check-script`, `service-unit`, `expose-tailnet-script`,
      `dev-script` y `db-migrate-script` se van con sus scripts.
- [ ] `crates/server/shared/*.json` se generan y verifican desde tests `rust-shared-*` de `packages/core` y
      `packages/server`. Sin el código de Node, los que dependen de `server` dejan de tener fuente: el JSON pasa a
      editarse a mano.
- [ ] `vitest.config.ts` (alias `@prdm/server`), `tsconfig.json` y `tsconfig.test.json` referencian el paquete.
- [x] CI corre `cargo audit`. Lo que se ignora, y por qué, está en `.cargo/audit.toml`.
- [ ] `scripts/memory-lib.mjs` reconoce el proceso Node y `prdm-server`: quitar lo de Node.

### Scripts de `packages/server/scripts` sin comando en Rust

- [ ] `scripts/rsi/cycle-prompt.md` llama a `deploy.mjs`, `smoke-check.mjs` y `rollback.mjs`: cambiar por
      `target/release/prdm-server deploy`, `smoke-check` y `rollback <sha>`, y permitirlos en los settings del loop.
      El loop (`scripts/rsi/driver.mjs`) sigue en Node: no importa nada de `packages/server`.
- [ ] `dev.mjs`: en desarrollo, `cargo run -p prdm-server` y `npm run dev --workspace=@prdm/app`.
- [ ] `eval-construir.mjs` y `eval-design.mjs` hablan por HTTP: moverlos a `scripts/` si se siguen usando.
- [ ] `verify-agent-prd-journeys.mjs` importa el agente de Node y `verify-deepseek.mjs` usa su dependencia `openai`:
      borrarlos.
