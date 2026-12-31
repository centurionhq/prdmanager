# Sin Node en el servidor (PRD-050, WO-1367)

El backend son dos binarios en Rust: `prdm-server` (`127.0.0.1:4601`) y `prdm-collab` (`127.0.0.1:4612`, con su
API interna en `4613`). Node queda para compilar la app, el CLI, el proxy del plugin, el loop RSI y las pruebas.

## Comandos de operación

Se corren desde el checkout en uso con `target/release/prdm-server`; toman de `.env` (o `--env-file <ruta>`,
antes del comando) lo que el entorno no defina.

| Comando | Variables |
|---|---|
| `migrate`, `migrate --status` | `DATABASE_MIGRATION_URL` |
| `graph-rebuild` | `DATABASE_URL`, `FALKORDB_PASSWORD`, `FALKORDB_HOST`, `PRDM_FALKORDB_PORT`, `FALKORDB_GRAPH_NAMESPACE` |
| `collab-owner [status\|rust\|node]` | `DATABASE_MIGRATION_URL` |
| `bootstrap-superadmin [--additional]` | `DATABASE_MIGRATION_URL`, `BETTER_AUTH_SECRET` |
| `check-config`, `smoke-check`, `deploy`, `rollback <sha>`, `expose-tailnet [--dry-run\|--revert]` | `PRDM_SERVER_PORT`, `PRDM_SERVICE_NAME`, `PRDM_INTEGRATION_BRANCH` |

Las migraciones viven en `packages/db/migrations` y van dentro del binario. No hay generación desde un esquema:
cada migración nueva se escribe a mano y se agrega a `meta/_journal.json` con un `when` mayor que el anterior.

## Pasar una instalación que todavía corre Node

Desde el checkout en uso, con las units actuales andando. Lo hace una persona: detiene units.

1. Guardar las units actuales, que son la vuelta atrás:

   ```sh
   mkdir -p ~/.local/state/prdmanager/units-con-node
   cp -a ~/.config/systemd/user/prdm-* ~/.local/state/prdmanager/units-con-node/
   systemctl --user cat prdm-gateway.service prdm-server.service
   ```

   Si alguna unit o drop-in define variables propias (rutas, puertos, hosts permitidos), pasarlas a `.env`.
2. Revisar `.env`: tiene que estar `PRDM_COLLAB_INTERNAL_SECRET` (`openssl rand -hex 32`; el servidor no arranca
   sin él). Borrar, si están, `PRDM_GATEWAY_*=0`, `PRDM_GATEWAY_UPSTREAM`, `PRDM_RUST_JOB_LANES` y
   `PRDM_NODE_OFF`: sin ellas todo queda encendido.
3. Traer y compilar:

   ```sh
   git pull --ff-only
   npm ci && npm run build && npm run build --workspace=@prdm/app
   cargo build --release -p prdm-server
   target/release/prdm-server check-config
   target/release/prdm-server migrate
   target/release/prdm-server collab-owner rust
   ```

4. Cambiar las units:

   ```sh
   units=~/.config/systemd/user
   systemctl --user disable --now prdm-gateway.service
   systemctl --user stop prdm-server.service
   rm -rf $units/prdm-gateway.service $units/prdm-gateway.service.d $units/prdm-server.service.d $units/prdm-collab.service.d
   for unit in prdm-server prdm-collab; do
     sed "s#REPO_ROOT#$PWD#g" crates/server/deploy/$unit.service.template > $units/$unit.service
   done
   systemctl --user daemon-reload
   systemctl --user enable prdm-collab.service prdm-server.service
   systemctl --user restart prdm-collab.service prdm-server.service
   target/release/prdm-server smoke-check
   ```

5. Comprobar en el navegador: entrar, editar un documento en dos pestañas y abrir la vista previa de un diseño.

## Volver atrás

```sh
git revert -m 1 --no-edit <sha del merge del corte>
npm ci && npm run build && npm run build --workspace=@prdm/app
cargo build --release -p prdm-server
units=~/.config/systemd/user
systemctl --user stop prdm-server.service prdm-collab.service
rm $units/prdm-server.service $units/prdm-collab.service
cp -a ~/.local/state/prdmanager/units-con-node/. $units/
systemctl --user daemon-reload
systemctl --user restart prdm-collab.service prdm-server.service prdm-gateway.service
systemctl --user enable prdm-gateway.service
```

El corte no trae migraciones, así que la base no se toca. La colaboración sigue siendo de Rust, como antes.
`prdm-server rollback <sha>` no sirve aquí: no revierte un commit de merge.
