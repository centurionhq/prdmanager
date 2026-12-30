# Poner la puerta de entrada en Rust delante de Node, y volver atrás (WO-1290, PRD-050)

La puerta (`prdm-server`) sirve ella las lecturas y escrituras migradas y reenvía a Node todo lo demás: login,
colaboración, agente, las herramientas MCP de diseño y lo que no puede terminar igual que Node. Los pasos los corre una persona, en el checkout que ejecuta `prdm-server.service`
(`$LIVE`). No hay cambios de datos ni de esquema.

## Puertos

| | Antes | Después |
|---|---|---|
| `127.0.0.1:4601` (lo que usan `tailscale serve`, ngrok, la CLI y el MCP) | Node | puerta |
| `127.0.0.1:4610` | libre | Node |
| `127.0.0.1:4602` (vista previa de diseños) | Node | Node, sin cambios |

Como la puerta toma el puerto de Node, no se toca `tailscale serve`, ni el `.env`, ni la configuración de los
clientes. Node escucha solo en `127.0.0.1`: nadie de fuera de la máquina puede saltarse la puerta.

## Qué lee la puerta

La unit carga el mismo `.env` que Node, así que los valores son los mismos:

| Variable | Para qué |
|---|---|
| `DATABASE_URL` | Postgres, con el rol `prdm_app` (nunca `prdm_owner`: se saltaría la seguridad por fila) |
| `BETTER_AUTH_SECRET` | verificar la cookie de sesión |
| `PRDM_PUBLIC_URL` | nombre de la cookie y cabeceras de seguridad |
| `PRDM_TRUSTED_ORIGINS` | chequeo de origen de los pedidos que escriben |
| `FALKORDB_PASSWORD` (y `FALKORDB_HOST`, `PRDM_FALKORDB_PORT`, `FALKORDB_GRAPH_NAMESPACE`) | leer el grafo |
| `DEEPSEEK_API_KEY` | que las lecturas de Construir existan, igual que en Node |
| `NODE_ENV`, `PRDM_PREVIEW_URL` | nombre de la cookie, HSTS y `frame-src` |
| `TZ` | las fechas sin zona de los filtros de auditoría. Si se define para uno, definirla para los dos |

Si falta una de las cuatro primeras, la puerta arranca, avisa en el log y reenvía todo a Node.

La unit agrega `PRDM_GATEWAY_LISTEN`, `PRDM_GATEWAY_UPSTREAM` y `PRDM_GATEWAY_TRUST_PROXY=1`. Node necesita
`PRDM_TRUST_PROXY=1` y `PRDM_SERVER_PORT=4610`, que pone su drop-in.

systemd no lee el `.env` exactamente como Node: no acepta `export` ni comentarios al final de una línea. Revisarlo
antes (no tiene que imprimir nada):

```bash
grep -nE '^[[:space:]]*export |^[A-Za-z_]+=[^"'"'"']*[[:space:]]#' .env | cut -d= -f1
```

## Qué escribe la puerta (fase 3, SDD-178, WO-1323)

- En la app: crear y publicar documentos, generar, reclamar, completar y cancelar Work Orders, y triar, cerrar y
  marcar duplicado el feedback.
- En `/api/v1`: informes de código (con OIDC de GitHub Actions), reconocimiento de drift, `impacts_paths` e
  importación.
- En el MCP remoto: las herramientas de Work Orders, feedback, documentos y `sync_impacts_paths`.

Node y la puerta escriben la misma base y el mismo grafo a la vez, con el mismo bloqueo por proyecto en Postgres.
Lo que necesita a Node (un documento abierto en un editor, un pedido que la puerta rechazaría) se le reenvía sin
haber escrito nada; después de un intento de commit no se reenvía nunca. No hay cambios de esquema respecto de
Node: la vuelta atrás no toca datos.

- **Límites por minuto**: cada proceso cuenta los suyos (MCP, 120 por token; informes de código, 30). Con la puerta
  delante, un token puede llegar al doble mientras parte de sus pedidos los resuelva Node.
- **Salida a internet**: para verificar el OIDC, la puerta baja las claves de
  `token.actions.githubusercontent.com`. Si no puede, el informe queda como `preview`.
- **Claves de prueba**: `PRDM_TEST_GITHUB_OIDC_JWKS` solo existe en los binarios de desarrollo; el `release` no la
  lee.

## La SPA, la salud y el marketplace de plugins (WO-1365, apagado por defecto)

Con `PRDM_GATEWAY_STATIC=1` (un `Environment=` de la unit o una línea del `.env`) la puerta sirve ella, sin Node:

- la SPA de `packages/app/dist`: archivos, el `index.html` con el nonce de CSP y 404 real en lo que no es ruta;
- `GET /api/health`: `200` si Node responde que está bien, `503` si no (`/api/health/turns` sigue siendo de Node);
- `/plugins/centurion.git`, de solo lectura, construido al arrancar con lo commiteado en `plugins/` y
  `PRDM_PUBLIC_URL`. El commit es el mismo que construye Node.

`/api/`, `/collab`, `/mcp` y todo lo que no es `GET`/`HEAD` sigue yendo a Node. Sin la variable, todo se reenvía
como antes. Las rutas son relativas al `WorkingDirectory`; se cambian con `PRDM_GATEWAY_APP_DIST` y
`PRDM_GATEWAY_PLUGINS_DIR`. Si falta `index.html` la puerta no arranca. Si el repositorio de plugins no se puede
construir, se registra el error y esas rutas van a Node.

- El `dist` se lee en cada pedido: un build nuevo se ve sin reiniciar. Un cambio en `plugins/` o en el mapa de
  rutas (`packages/contracts/src/app-route-map.ts`) necesita recompilar o reiniciar la puerta.
- El límite de 300 pedidos cada 15 minutos por IP del repositorio lo cuenta la puerta.
- Diferencias con Node: no atiende `Range`, y una ruta que intenta salir del `dist` con `%2e%2e` es un 404 (Node
  da 500).
- Comparación con Node: `npm run typecheck && cargo test --test public_site -- --ignored`.

## Desplegar

```bash
LIVE=$(systemctl --user show -p WorkingDirectory --value prdm-server.service)
cd "$LIVE"
git rev-parse HEAD                      # anotar
git pull --ff-only
npm ci
npm run build && npm run build --workspace=@prdm/app
cargo build --release -p prdm-server

sed "s#REPO_ROOT#$LIVE#g" crates/server/deploy/prdm-gateway.service.template > ~/.config/systemd/user/prdm-gateway.service
mkdir -p ~/.config/systemd/user/prdm-server.service.d
cp crates/server/deploy/prdm-server-behind-gateway.conf.template ~/.config/systemd/user/prdm-server.service.d/gateway.conf
systemctl --user daemon-reload
systemctl --user restart prdm-server.service          # Node pasa a 4610; unos segundos sin servicio
systemctl --user enable --now prdm-gateway.service    # la puerta toma 4601
```

## Comprobar

```bash
curl -fs http://127.0.0.1:4601/_gateway/health        # la puerta
curl -fs http://127.0.0.1:4601/api/health             # Node, a través de la puerta
ss -ltn | grep -E ':(4601|4610) '                     # los dos solo en 127.0.0.1
journalctl --user -u prdm-gateway.service -n 30       # sin "everything is proxied" ni "request failed"
```

Y en el navegador, por la URL de siempre: iniciar sesión, abrir el Árbol, editar un documento (colaboración),
mandar un mensaje en Construir (respuesta en vivo), y reclamar y cancelar una Work Order de prueba (escritura de la
puerta). Desde un agente, `get_project` y `submit_feedback` por el MCP remoto. En la CI, que el informe de la rama
principal siga quedando como `baseline`.

## Vuelta atrás

```bash
systemctl --user disable --now prdm-gateway.service
rm ~/.config/systemd/user/prdm-server.service.d/gateway.conf
systemctl --user daemon-reload
systemctl --user restart prdm-server.service          # Node vuelve a 4601
```

Node conserva todas sus rutas: no hace falta volver de commit. Lo que escribió la puerta queda como si lo hubiera
escrito Node.

## Colaboración en Rust (no habilitada por defecto, PRD-050)

`/collab` puede servirlo un proceso aparte, `prdm-collab`. El corte y la vuelta atrás están en `collab-cutover.md`
(`scripts/collab-cutover.sh`); las condiciones y lo que no está probado, en `collab-go-no-go.md`.

## Al actualizar después

`packages/server/scripts/deploy.mjs` reconstruye y reinicia solo Node. Si cambió `crates/`, la matriz de permisos,
los sistemas de diseño incluidos o el `.env`:

```bash
cargo build --release -p prdm-server && systemctl --user restart prdm-gateway.service
```

Un cambio en una lectura o escritura migrada hay que hacerlo en Node y en la puerta: las pruebas de paridad (`test:db`) las
comparan.

## Memoria medida (2026-12-30)

Servicios aislados, datos sintéticos (500 documentos, 2500 nodos, 1000 commits, 3000 entradas de auditoría),
binario `release`, Node compilado con los límites de su unit, 8 pedidos a la vez durante 60 s sobre 23 lecturas.
RSS en MiB (PSS entre paréntesis).

| | Node | Puerta | Pedidos/s |
|---|---|---|---|
| Sin puerta, en reposo | 140 (99) | — | — |
| Sin puerta, leyendo (pico) | 194 (151) | — | 138 |
| Con puerta, en reposo | 138 (97) | 8 (5) | — |
| Con puerta, leyendo (pico) | 155 (112) | 135 (132) | 465 |
| Sin puerta, solo `graph/full` y `graph/tree` | 205 (162) | — | 25 |
| Con puerta, solo `graph/full` y `graph/tree` (90 s) | 150 (107) | 160 (158) | 45 |

La puerta usa jemalloc (dos arenas y purga al segundo, fijadas al compilar en `.cargo/config.toml`), así que
devuelve lo que usó. Medido con la puerta sola, binario `release`, 8 pedidos a la vez durante 40 s sobre el
grafo completo, el árbol, las órdenes y un nodo (500 documentos, 2000 órdenes, 1000 commits), RSS en MiB:

| Asignador | En reposo | Pico | 15 s después | Pedidos en 40 s |
|---|---|---|---|---|
| glibc con `MALLOC_ARENA_MAX=2` (antes) | 8 | 189 | 166 | 2292 |
| jemalloc | 9 | 182 a 203 | 20 | 6575 |

Las dos columnas de la tabla anterior que miden a la puerta bajo carga son de antes del cambio. Compilar fuera
del repositorio (sin `.cargo/config.toml`) deja los valores por defecto de jemalloc, con picos de más de 1 GB:
compilar siempre desde `$LIVE`.

El pico lo ponen las lecturas del grafo completo hechas a la vez. `MemoryMax=512M` deja lugar para eso y para una
comparación de versiones grande (la tabla puede llegar a 128 MB, y se calcula de a una).

Con escrituras (fase 3, 2026-12-30), binario `release`: 10 MiB en reposo, y un pico de 34 MiB con 200 llamadas MCP
de escritura a la vez repartidas entre Node y la puerta sobre un proyecto de pocos documentos.
