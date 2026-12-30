# Pasar la instalación viva a FalkorDB, y volver atrás (WO-1254, PRD-050)

El grafo es derivado: FalkorDB arranca vacío y se reconstruye desde Postgres. Los documentos, usuarios y diseños no
se mueven. Los pasos los corre una persona, desde el checkout que ejecuta `prdm-server.service`.

No usar `docker compose down -v`, `docker compose up --remove-orphans` ni borrar el volumen
`prdmanager_neo4j-data`: es la vuelta atrás.

## Antes

1. Agregar la contraseña al `.env` del checkout vivo. **Sin borrar las variables `NEO4J_*`**, que usa la vuelta atrás.
   Sin `FALKORDB_PASSWORD`, ni el servidor nuevo arranca ni `docker compose` acepta el archivo.

   ```bash
   printf '\nFALKORDB_PASSWORD=%s\n' "$(openssl rand -hex 24)" >> .env
   ```

2. Anotar el commit actual: `git rev-parse HEAD`.

## Despliegue

El servidor no se detiene: el grafo se carga en FalkorDB mientras el anterior sigue atendiendo sobre Neo4j, y el
único corte es el del `restart`. Los comandos usan `$LIVE`, el checkout que ejecuta `prdm-server.service`.

```bash
LIVE=$(systemctl --user show -p WorkingDirectory --value prdm-server.service)
NUEVA=$HOME/.local/share/prdm-worktrees/deploy-falkordb

# 1. Código nuevo en un worktree aparte: `graph:rebuild` no existe en el que está corriendo.
git -C "$LIVE" fetch origin
git -C "$LIVE" worktree add --detach "$NUEVA" origin/main
cd "$NUEVA" && npm ci

# 2. Solo FalkorDB. Postgres sigue como está.
docker compose --env-file "$LIVE/.env" up -d --wait falkordb

# 3. Primera carga, con el servidor anterior atendiendo. Termina con "N project(s), 0 failed".
#    Solo lee Postgres: no le quita publicaciones pendientes a Neo4j.
node --env-file="$LIVE/.env" --import tsx --conditions=@prdm/source packages/server/src/cli/run-rebuild-graph.ts

# 4. Actualizar el checkout vivo y reiniciar. Mientras corre `npm ci`, el proceso anterior sigue con lo ya cargado
#    en memoria, pero algo que cargue recién entonces puede fallar; el build cambia el frontend que sirve.
cd "$LIVE"
git pull --ff-only
npm ci
npm run build --workspace=@prdm/app
systemctl --user restart prdm-server.service
systemctl --user status prdm-server.service

# 5. Obligatorio: lo escrito entre el paso 3 y el reinicio solo llegó a Neo4j.
npm run graph:rebuild

# 6. Borrar el worktree auxiliar.
git worktree remove --force "$NUEVA"
```

Si el paso 2 o el 3 fallan, no seguir: la instalación no cambió. `npm run graph:rebuild` se puede repetir, también
con el servidor nuevo corriendo, y sirve si se pierde el volumen `falkordb-data`. Si algún proyecto falla, el
comando lo nombra, sale con código 1 y publica los demás.

Comprobar: abrir el Árbol, Drift y Órdenes de un proyecto conocido, y
`journalctl --user -u prdm-server.service -n 50`.

Para los tests, una vez: `npm run test:services` (crea `falkordb-test`). Los contenedores `neo4j-test*` que hayan
quedado ya no los usa nadie, pero un checkout que siga en el código anterior sí.

## Una vez validado

Liberar la memoria de Neo4j, **conservando los volúmenes**:

```bash
docker stop prdmanager-neo4j prdmanager-neo4j-proxy
```

## Vuelta atrás

El volumen de Neo4j tiene el grafo del momento del cambio. Lo escrito después está en Postgres, así que hay que
volver a publicarlo.

```bash
systemctl --user stop prdm-server.service
git checkout <commit anotado antes>   # o revertir el merge con `git revert -m 1 <merge>`
npm ci
npm run build --workspace=@prdm/app
docker compose up -d --wait neo4j neo4j-proxy

# Republicar en Neo4j lo que cambió. Usa el recorrido de `graph:rebuild` sobre el código anterior.
# La versión de ese commit marca cada proyecto como pendiente y usa `recover()`, que el código anterior sí tiene.
git show 37639b79:packages/server/src/graph-rebuild.ts > packages/server/src/graph-rebuild.ts
cat > packages/server/src/rebuild-neo4j.ts <<'EOF'
import { Neo4jGraphDatabase } from '@prdm/core';
import { createPool } from '@prdm/db';
import { rebuildGraph } from './graph-rebuild.js';

const pool = createPool({ connectionString: process.env.DATABASE_URL! });
const db = Neo4jGraphDatabase.connect({
  uri: process.env.NEO4J_URI ?? 'neo4j://127.0.0.1:7687',
  username: process.env.NEO4J_USERNAME ?? 'neo4j',
  password: process.env.NEO4J_PASSWORD!,
  database: process.env.NEO4J_DATABASE ?? 'neo4j',
});
console.log(await rebuildGraph(pool, db, console.log));
await db.close();
await pool.end();
EOF
node --env-file=.env --import tsx --conditions=@prdm/source packages/server/src/rebuild-neo4j.ts
rm packages/server/src/rebuild-neo4j.ts packages/server/src/graph-rebuild.ts

systemctl --user restart prdm-server.service
```

FalkorDB puede quedar encendido o detenerse con `docker stop prdmanager-falkordb`; su volumen no estorba.
