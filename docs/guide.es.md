# prdmanager — guía detallada

Un grafo de producto que une **Feature Tree** (MRD/PRD/FR), **Blueprints** (SDD/ADR), **Work Orders**, **Artifacts**, **Feedback** y **código**, como SaaS multi-organización. Asistentes de IA lo usan vía MCP, la app web lo muestra y lo edita, y el servidor detecta cuándo la documentación y el código se desincronizan.

- **El servidor guarda los documentos** (Postgres); FalkorDB es el índice del grafo y se reconstruye desde ahí (`prdm-server graph-rebuild`).
- **El backend son dos binarios en Rust** (`prdm-server` y `prdm-collab`); Node queda para la app, la CLI, el plugin, el loop RSI y las pruebas. Ver `docs/model/node-removal.md`.
- **Este repositorio está vinculado a su propio proyecto remoto** (ver "SaaS multi-organización"): no tiene carpeta `docs/` de gobernanza.

## Stack

| Componente | Tecnología |
|---|---|
| Servidor | Rust (axum, sqlx, yrs); versión en `rust-toolchain.toml` |
| App | React + Vite |
| CLI y herramientas | Node 24 (`.nvmrc`), TypeScript, npm workspaces |
| Datos | PostgreSQL y FalkorDB en Docker |
| Tests | cargo test, vitest, Playwright |

## Monorepo

| Ruta | Responsabilidad |
|---|---|
| `crates/server` | `prdm-server` (API, app, MCP, vistas previas, trabajos) y `prdm-collab` (documentos colaborativos) |
| `crates/{agent,design-html,export}` | Agente conversacional, HTML de diseños y exports |
| `packages/app`, `packages/ui` | App web |
| `packages/cli`, `plugins/` | CLI `prdm` y plugin de Claude Code |
| `packages/core`, `packages/contracts`, `packages/collab` | Dominio y contratos compartidos con la app y la CLI |
| `packages/db/migrations` | Migraciones de Postgres (las compila el servidor) |
| `packages/e2e`, `packages/testkit` | Recorridos Playwright y helpers de tests |

Scripts raíz: `npm run build`, `npm run typecheck`, `npm run dev`, `npm run prdm -- <cmd>`, `npm test`, `npm run test:e2e`, `npm run db:migrate`, `npm run graph:rebuild`, `npm run collab:owner`.

## Inicio rápido

Requiere Node 24 (con [nvm](https://github.com/nvm-sh/nvm): `nvm install`), Rust (`rustup`) y Docker.

```bash
npm run setup             # crea .env con secretos propios (no pisa uno existente)
docker compose up -d      # FalkorDB, Postgres y Mailpit
npm ci && npm run build && npm run build --workspace=@prdm/app
npm run db:migrate        # el servidor no migra al arrancar
npm run dev               # prdm-collab, prdm-server (:4601) y Vite (:5173); un Ctrl-C detiene todo
```

El primer superadministrador se crea con `npm run bootstrap` (pide un código de una app de autenticación). La app se abre en `http://127.0.0.1:4601`; en el servidor de Vite (`:5173`) el inicio de sesión se rechaza. Instalar el servidor como units de systemd, desplegar y volver atrás: `docs/model/node-removal.md`.

## Ciclo de Vida Determinista

El motor bloquea avances si no se cumplen invariantes en cada etapa. Máquina de estados:

| Etapa | Artefacto(s) | Invariante | Error sin |
|---|---|---|---|
| **1. Ingesta** | `FB` (Feedback), `ART` (Artifact) | FB: `informs` hacia feature O `root: true`; ART: `provides_context_for` hacia feature O `root: true` | issue `lifecycle_violation` |
| **2. Definición** | `MRD`, `PRD`, `FR` | Validación Zod + al menos una relación `[:JUSTIFIED_BY]` hacia FB/ART | issue `lifecycle_violation` |
| **3. Diseño** | `SDD`, `ADR` | `impacts_paths` no vacío + sección `## Tareas` con al menos un checkbox | issue `lifecycle_violation` |
| **4. Planificación** | `WO` (Work Order) | Se generan al publicar el diseño (o con `generate_work_orders`), siempre nace `pending` | — |
| **5. Ejecución** | Commits de código | Commit que toca código gobernado exige trailer `Refs: WO-xxx` hacia WO `pending`/`in_progress`/`out_of_sync` de este proyecto cuyo blueprint cubre al menos un path tocado | hook `commit-msg` rechaza el commit |
| **6. Cierre** | Feature + Blueprints | Cierre de la feature desde la app: todos los blueprints implementados (`done`), 0 drift en el proyecto, firma del arquitecto | `get_closure_readiness` lista los checks pendientes |

Todo issue de ciclo de vida (etapas 1-3) usa el mismo `kind: lifecycle_violation`; no hay códigos por regla individual.

### Cierre de una Work Order

Una Work Order termina de una de dos formas. Las declara el agente o el usuario a través del MCP:

- **Completar** (`complete_work_order`): exige declarar el commit sha del trabajo. No hay cierre sin commit y no se espera a CI.
- **Cancelar** (`archive_work_order`): exige categoría y motivo.

| Categoría | Cuándo |
|---|---|
| `resuelto_sin_commit` | Ya está resuelta y no hay un commit propio que declarar |
| `descartada` | Se decidió no hacerla |
| `duplicada` | Otra Work Order cubre el mismo trabajo |

La cancelación existe para que una Work Order resuelta no quede abierta porque no se sabe cuál fue su commit.

## Política de Commits (Refs)

### Git Hook `commit-msg`

Instalado por `prdm hooks install` en el directorio que devuelve `git rev-parse --git-path hooks` (honra `core.hooksPath`, worktrees y husky; no depende de ninguna variable de entorno propia). Valida el trailer `Refs: WO-xxx`:

- Solo se aplica a commits que tocan **código gobernado** (archivos listados en `impacts_paths` de blueprints activos)
- Trailer requerido: `Refs: WO-NNN` (donde WO está en estado `pending`, `in_progress` o `out_of_sync`)
- WO debe tener un blueprint cuyo `impacts_paths` cubre al menos uno de los archivos tocados
- Bypass: `PRDM_SKIP_HOOKS=1 git commit` (desactiva hooks para un commit puntual)

### Validación en CI

```bash
# Validar un mensaje de commit (usado por el hook)
npm run prdm -- check commit-msg <archivo-mensaje>

# Validar todos los commits en un rango (para CI/PR)
npm run prdm -- check commits --range origin/main..HEAD
```

Cumple la política de commits sin requerir FalkorDB. Basado en:
- Diff del commit (incluyendo borrados, `--no-renames`)
- `governs`/`impacts_paths` en HEAD e índice
- `enforce_refs` y `enforce_refs_since` del proyecto
- Grandfathered: lista de exenciones

## Modelo de Documentos

| Tipo | Label del grafo | Frontmatter → Relación |
|---|---|---|
| `MRD`, `PRD`, `FR` | `:Feature` | `implements`, `evolves_from` → `EVOLVES_FROM`; `justified_by`, inlinks `informs`/`provides_context_for` → `JUSTIFIED_BY` |
| `SDD`, `ADR` | `:Blueprint` | `architects` → `ARCHITECTS`; `impacts_paths` → `(:CodeRef)-[:GOVERNED_BY]->` |
| `WO` | `:WorkOrder` | `implements` → `IMPLEMENTS`; `assigned_to: agent:x` → `ASSIGNED_TO` |
| `ART` | `:Artifact` | `provides_context_for` → `PROVIDES_CONTEXT_FOR`; `inlinks` (invert) |
| `FB` | `:Feedback` | `informs` → `INFORMS` |
| Commit | `:Commit` | `Refs: WO-012` → `RESOLVES` |

## CLI

La CLI trabaja contra un proyecto remoto: `login`, `logout`, `link <org>/<proyecto> --server <url> [--import] [--mcp]`, `mcp-proxy`, `sync [--check] [--json]`, `sync ack <ID|all> --reason <motivo>`, `hooks install [--force]`, `check commit-msg <archivo>`, `check commits --range <a..b>`. Se corre con `npm run prdm -- <cmd>` o, tras compilar, `node packages/cli/dist/index.js <cmd>`. La documentación, las Work Orders y el feedback se manejan desde la app o por MCP.

## El servidor

`npm run dev` levanta `prdm-collab`, `prdm-server` y Vite desde los fuentes (`scripts/dev.mjs`), con la configuración de `.env`.

### Compartir el servidor en el tailnet (SDD-136)

`prdm-server expose-tailnet` publica el servidor local (`127.0.0.1:4601`, unit `prdm-server.service`) en tu tailnet con `tailscale serve` por HTTPS. Nunca usa `funnel`: no queda expuesto a internet. Requisitos, una sola vez: MagicDNS y HTTPS Certificates activados en la consola de Tailscale, y `sudo tailscale set --operator=$USER`.

```bash
target/release/prdm-server expose-tailnet --dry-run   # muestra el plan sin cambiar nada
target/release/prdm-server expose-tailnet             # publica, reinicia y verifica
target/release/prdm-server expose-tailnet --revert    # vuelve a la configuración anterior
```

Publica además las vistas previas de diseños (`127.0.0.1:4602`) en el puerto `8443`: otro origen, sin sesión (ADR-013). Cambia `PRDM_PUBLIC_URL`, `PRDM_TRUSTED_ORIGINS`, `PRDM_PREVIEW_URL` y `PRDM_TRUST_PROXY` en `.env`; las líneas anteriores quedan en `~/.local/state/prdmanager/tailnet-expose.json` para `--revert`, y si la verificación falla revierte solo. Desde entonces el login web es solo por la URL del tailnet; la CLI y el MCP con token siguen funcionando contra `http://127.0.0.1:4601`.

### Instalar el plugin de Claude Code (SDD-134)

Es la forma de conectar un repositorio: no hace falta clonar este, ni la CLI `prdm`, ni ningún paquete npm. El servidor publica el plugin en `/plugins/centurion.git` (solo lectura, solo lo commiteado en `plugins/`). La pantalla **Construir** de la web (`/o/<org>/p/<proyecto>/construir/developer`) muestra estos mismos pasos con la URL y el proyecto ya puestos.

Requisitos en la máquina del developer: Claude Code, git, Node y acceso de red al servidor. La URL tiene que ser `https` (la del tailnet), salvo en `localhost`, `127.0.0.1` o `[::1]`.

1. Crear en la web una credencial personal con los permisos `mcp:read` y `mcp:write`.
2. Instalar:

   ```bash
   claude plugin marketplace add <servidor>/plugins/centurion.git
   claude plugin install centurion@centurion
   ```

3. Cargar la credencial, que es lo único que se configura (la URL del servidor ya viene puesta). Dentro de Claude Code, `/plugin configure centurion@centurion` y pegarla en «Token personal». O desde bash o zsh, ejecutando la línea, pegando la credencial (no se ve) y apretando Enter:

   ```bash
   read -rs CENTURION_TOKEN && printf '{"token":"%s"}' "$CENTURION_TOKEN" | claude plugin configure centurion@centurion --values-stdin; unset CENTURION_TOKEN
   ```

   No la pases con `--config token=…`: quedaría en el historial de la shell.

   Después de guardarla, reiniciar Claude Code para que el plugin la tome.
4. Abrir Claude Code en un repositorio con `.prdm.yaml` en la raíz: de ahí sale el proyecto. La pantalla Construir da el contenido si falta.

Cada commit tiene que llevar `Refs: WO-<número>`. El plugin solo revisa los `git commit` que ejecuta Claude Code (si no puede leer el mensaje, avisa sin bloquear): los que se escriben a mano no pasan por él, así que hay que agregar la línea uno mismo.

El plugin no se actualiza solo. Cuando cambie (el servidor lo vuelve a construir al arrancar), correr y reiniciar Claude Code:

```bash
claude plugin marketplace update centurion && claude plugin update centurion@centurion
```

### Diseños para quien construye (SDD-168)

El diseño de un PRD o un FR llega a quien lo implementa, en la versión que se aprobó:

- **Qué se aprueba.** Publicar un MRD, BC, PRD o FR fija la revisión de cada diseño asociado y los tokens con que se veía. Lo que se edite después no cambia lo aprobado; quien puede publicar aprueba la versión nueva. Lo publicado antes de este cambio queda «sin versión aprobada».
- **Cómo llega.** `get_work_order_context` agrega un índice de los diseños del linaje de la orden: pantallas, sección, versión aprobada, design system y cómo leerlos. Las pantallas se leen con `get_design`, `read_design_file` y `read_design_system` por revisión, y `diff_design` dice qué cambió después. Alcanza un token `mcp:read` de quien puede ver el proyecto, incluido el rol developer.
- **En las tareas.** Un SDD o ADR cita la pantalla de cada tarea de interfaz como `Pantalla: <diseño>/<ruta>`, y la orden la muestra primero.

Las skills `implement-wo` y `close-wo` piden leer el diseño antes de implementar y comparar después. Para que una versión nueva del plugin llegue: commit en `plugins/`, reiniciar el servidor y, en cada máquina, `claude plugin marketplace update centurion && claude plugin update centurion@centurion` y reiniciar Claude Code. Las instrucciones del servidor MCP llevan la regla principal aunque el plugin esté viejo.

## SaaS multi-organización: MCP remoto y sync verificado por CI (SDD-010)

Para organizaciones que corren prdm como SaaS multi-tenant, los developers trabajan con repositorios **vinculados en remoto**: la documentación y la política de `Refs:` viven en el servidor, no en el repo. La CLI reenvía al code assistant vía un proxy MCP local, y el workflow de CI acredita el estado del código con un token OIDC de GitHub Actions firmado, sin guardar secretos de larga vida accesibles desde cualquier rama.

> **Este mismo repositorio corre en modo remoto** desde que se migró (organización `centurionhq`, proyecto `prdmanager` en su propia instancia SaaS): ya no tiene `docs/`, y `.prdm.yaml` apunta a ese servidor. El servidor vive local en la máquina de desarrollo (`http://127.0.0.1:4601`) y no se expone a internet (a lo sumo al tailnet, ver "Compartir el servidor en el tailnet"). Por eso el workflow de CI de GitHub Actions no puede alcanzarlo: este repo no tiene un job `sync-check` y no reporta desde CI (no hay fallback local).

### Login y vinculación

Primero, autenticate contra tu servidor prdm con tu token personal:

```bash
prdm login --server https://tu-org.prdm.example
# Pide el token por prompt oculto; lo guarda en $XDG_CONFIG_HOME/prdm/credentials.json (modo 0600)
```

Después vinculá el repo a un proyecto remoto:

```bash
prdm link acme/widgets --server https://tu-org.prdm.example --mcp
# Escribe version: 2 en .prdm.yaml con la sección remote (server/org/project)
# Graba localmente (nunca en el repo) el graphProjectId vinculado, para detectar un .prdm.yaml editado
# Agrega la entrada stdio de prdm mcp-proxy a .mcp.json
```

Tu `.prdm.yaml` queda así:

```yaml
version: 2
project:
  id: prj_...
  name: widgets
remote:
  server: https://tu-org.prdm.example
  org: acme
  project: widgets
  offline_policy: warn  # o 'block' si exigís red para cada commit
```

`.prdm/remote/` (la caché de los documentos de governance del servidor) se agrega a `.gitignore`.

### Uso con un code assistant

Después de `prdm link --mcp`, tu `.mcp.json` incluye (solo si hay un comando `prdm` en el `PATH`; si no, el repo queda vinculado, `.mcp.json` no se toca y la CLI indica cómo instalar el plugin Centurion con `claude plugin marketplace add <servidor>/plugins/centurion.git`):

```json
{
  "prdm-remote": {
    "type": "stdio",
    "command": "prdm",
    "args": ["mcp-proxy"]
  }
}
```

Esta entrada es **segura de commitear** — no contiene secretos. `prdm mcp-proxy` resuelve servidor, proyecto y token en tiempo de ejecución desde tu login local y `.prdm.yaml` de este repo exacto, y reenvía cada request de tu code assistant por Streamable HTTP. Se niega a correr si se invoca desde dentro de un `node_modules` (nunca confía en un binario que el propio repo podría controlar), y aborta sin enviar nada si `.prdm.yaml` no coincide con lo que vinculaste (servidor u otro proyecto).

### Workflow de CI: GitHub Actions con OIDC

El CI en modo remoto no corre FalkorDB: reporta el estado del código al servidor, y es el servidor quien calcula el drift. Un token OIDC de GitHub Actions prueba que el reporte viene de verdad de tu repo, en la rama por defecto, en un push real.

Ejemplo de `.github/workflows/prdm-sync.yml`:

```yaml
name: prdm-remote-sync

on:
  push:
    branches: [main]  # Solo la rama por defecto puede volverse baseline oficial

permissions:
  contents: read
  id-token: write  # Necesario para pedirle a GitHub el token OIDC

jobs:
  sync-check:
    runs-on: ubuntu-latest
    environment: prdm-ci  # Un Environment de GitHub protegido: solo la rama por defecto llega a estos secrets
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version-file: .nvmrc

      - run: npm ci
      - run: npm run build
      - run: npm run typecheck
      - run: npm test

      # En CI, PRDM_TOKEN es obligatorio (nunca se lee del archivo local de credenciales, que en un
      # runner limpio no existe) y PRDM_SERVER debe coincidir con remote.server de .prdm.yaml.
      - run: node packages/cli/dist/index.js sync --check
        env:
          PRDM_SERVER: ${{ secrets.PRDM_SERVER }}
          PRDM_TOKEN: ${{ secrets.PRDM_TOKEN }}
```

**Puntos clave:**
- `permissions: id-token: write` habilita al job a pedir el token OIDC de GitHub Actions.
- `environment: prdm-ci` (o el nombre que uses) es un [Environment de GitHub](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment) con reglas de protección — así `PRDM_SERVER`/`PRDM_TOKEN` solo son visibles para jobs que corren en la rama por defecto, nunca para un PR de un fork.
- `PRDM_SERVER` y `PRDM_TOKEN` son obligatorios en CI: si falta cualquiera de los dos, `prdm sync` aborta con un error claro en vez de intentar adivinar o caer a un archivo local.
- Nunca uses `pull_request_target` para este job: le daría a código de un fork acceso a estos secretos protegidos.
- El token OIDC se adjunta al reporte automáticamente; el servidor verifica su firma contra el JWKS real de GitHub.

### Git hooks: validación del mensaje de commit

Los developers habilitan el hook `commit-msg`:

```bash
prdm hooks install
```

El hook valida el trailer `Refs: WO-xxx` en los commits que tocan código gobernado, usando la caché de política del servidor. En una máquina donde la CLI `prdm` no puede ejecutarse (no instalada, sin `node_modules`), el hook solo avisa (`prdm: CLI not available`) y deja pasar el commit; los hooks instalados con una versión anterior se actualizan volviendo a correr `prdm hooks install`. Si la caché tiene más de 10 minutos, intenta un refetch corto antes de evaluar; sin red, cae al `offline_policy` de `.prdm.yaml`:

```yaml
remote:
  offline_policy: warn  # 'warn' = permite el commit con aviso; 'block' = lo impide
```

### Importar un repo prdm existente

Para adoptar el modo remoto en un repo que ya tiene `.prdm.yaml` y documentos locales:

```bash
# El proyecto remoto de destino debe estar vacío
prdm link acme/widgets --server https://tu-org.prdm.example --import
# Lee y valida docs/, .prdm.yaml y .prdm/baseline.json localmente
# Sube todo al servidor preservando ids, estados y Work Orders
# La baseline importada queda marcada "no verificada por CI" hasta el primer reporte real con OIDC
```

La importación (una sola vez) exige:
- que el proyecto remoto de destino esté vacío;
- permiso de administrador de proyecto;
- que el conjunto de documentos pase la misma validación que corre el servidor al recibirlos.

Una vez importado, el primer push a la rama por defecto con un workflow de CI configurado convierte esa baseline en "verificada".

## Tests

```bash
# BD de test efímeras (falkordb-test 127.0.0.1:6380, postgres-test 127.0.0.1:5433) y las bases de las corridas en paralelo
npm run test:services

# Todo: sin BD (unit-node/unit-jsdom) + con BD (db) -- ver "Tests y CI" más abajo
# para la clasificación por directorio y qué corre en cada etapa local/CI.
npm test

# Cobertura (umbral 80%), corre contra las tres suites -- requiere test:services arriba
npm run coverage
```

### Corridas en paralelo

Hay un solo juego de servicios de test: `falkordb-test` (`127.0.0.1:6380`) y `postgres-test`. Cada worker escribe sus grafos en un espacio de nombres propio y, para correr en paralelo, usa su propia base Postgres `<nombre>_w<n>`, que crea `npm run test:services`. Sin esas bases, los tests corren en serie, siempre todos.

| Variable | Efecto | Por defecto |
|---|---|---|
| `PRDM_TEST_DB_WORKERS` | Bases a crear y tope de workers (`1` = serie, máx. 8) | núcleos − 2, máx. 6 |
| `PRDM_TEST_UNIT_WORKERS` | Workers de `unit-node`/`unit-jsdom` | núcleos − 2, máx. 6; `1` en CI |

`PRDM_TEST_DB_WORKERS` puede ir en `.env`; `PRDM_TEST_UNIT_WORKERS` solo en el entorno.

El e2e (`npm run test:e2e`, `packages/e2e`) compila los binarios y corre contra `prdm-server` y `prdm-collab` con un modelo falso; requiere la app compilada. Usa como mucho 4 workers. `npm run coverage` (y cualquier `vitest` que no sea solo `--project db`) corre los tests con BD en serie, porque los workers sin BD y con BD compartirían bases.

Los dos contenedores de test son de todos los checkouts y quedan siempre encendidos (`restart: unless-stopped`): nada los apaga solo ni levanta instancias de más, y `npm run test:db` y el e2e borran sus grafos al terminar. Postgres de test vive en memoria: tras reiniciar la máquina, `npm run test:services` vuelve a crear las bases por worker (sin ellas los tests corren en serie). `test:services` nunca recrea un contenedor en marcha. Las bases Postgres se comparten entre checkouts: dos corridas con BD a la vez se pisan.

Los tests de integración nunca usan BD de desarrollo (el helper lo rechaza si el puerto coincide).

Los tests de Rust que necesitan base están marcados `#[ignore]` y corren con `node scripts/run-rust-db-tests.mjs`.

## Tests y CI

PRD-008 separa la suite en tests sin BD y tests con BD, y mueve casi toda la validación contra FalkorDB/Postgres de GitHub Actions a la máquina del developer, en dos escalones (`pre-commit`/`pre-push`). `vitest.config.ts` clasifica cada archivo por directorio, no por lista de paths en `package.json` (ver proyectos `unit-node`, `unit-jsdom` y `db`).

| Etapa | Qué corre | BD |
|---|---|---|
| **pre-commit** | A la vez: `npm run typecheck` y `vitest related --run` sobre los archivos staged (proyectos `unit-node`/`unit-jsdom`). Los tests con BD no corren acá, ni los relacionados con el cambio: los corre pre-push | **No** |
| **pre-push** | `npm run build` y solo las pruebas relacionadas con lo que la rama cambia desde `origin/main` (unitarias, con BD; las del esquema (`packages/testkit`) si cambian las migraciones o los servicios; las de Rust con base de lo que cambió). El e2e se corre a mano al cerrar un cuerpo de trabajo (`npm run test:e2e`); `PRDM_PUSH_FULL=1 git push` corre todo | Sí, las relacionadas |
| **CI (GitHub Actions)** | solo `npm audit` y `cargo audit` | **No** |

Comandos:

```bash
# Tests sin BD (Docker apagado, es lo único que corre en CI)
npm run test:unit

# Tests con BD (FalkorDB + Postgres de test)
npm run test:db

# Levanta falkordb-test (6380), postgres-test (5433) y crea las bases para correr en paralelo
npm run test:services

# Verifica que ambas BD de test están arriba y responden (usado por el pre-push)
npm run test:services:check

# Instala los hooks pre-commit/pre-push versionados en scripts/hooks/ dentro de .git/hooks/
# (no toca commit-msg ni post-commit; si core.hooksPath apunta a otro directorio no instala
# nada, sale con error e indica el comando para corregirlo; sin --fix nunca cambia la config de git)
npm run hooks:install

# Si core.hooksPath es local al repo y apunta a un directorio que no existe en ningún worktree
# (p. ej. resto de un husky ya quitado), lo elimina y después instala. No toca config global,
# de sistema, de worktree ni incluida, ni un hooksPath cuyo directorio existe (husky en uso)
npm run hooks:install -- --fix
```

Cómo evitar los hooks: `PRDM_SKIP_HOOKS=1` (la misma variable que respeta `commit-msg`) antes del comando, o `git commit --no-verify` / `git push --no-verify`.

> **Evitar el pre-push deja el cambio sin ninguna validación contra BD.** Desde PRD-008, CI ya no levanta el grafo ni Postgres: la única red de seguridad contra regresiones que solo se ven con BD real es el pre-push local (que solo corre lo relacionado con el cambio: `PRDM_PUSH_FULL=1 git push` corre todo). Un `--no-verify`, un `PRDM_SKIP_HOOKS=1` o un clone sin `hooks:install` pueden llegar a `main` sin haber corrido un solo test contra BD.

**Dónde va un test nuevo.** La clasificación es por directorio (ver `vitest.config.ts` en la raíz para los patterns exactos):
- Sin BD (`test:unit`, proyectos `unit-node`/`unit-jsdom`): `scripts/tests/**/*.test.ts`, `packages/*/tests/unit/**/*.test.ts`, `packages/*/tests/client/**/*.{test.ts,test.tsx}` y `packages/app/tests/collab/**/*.test.ts`.
- Con BD (`test:db`, proyecto `db`): `packages/*/tests/{integration,e2e,collab,isolation,learning}/**/*.test.ts` (excepto `packages/app/tests/collab`, que va sin BD).
- Playwright (`*.spec.ts`) no matchea ningún proyecto de Vitest; corre aparte: a mano, o con `PRDM_PUSH_FULL=1 git push`.

Si un test que abre FalkorDB o Postgres queda mal ubicado en `tests/unit`, el guardarraíl de `packages/testkit` (`testFalkorConfig` en `db.ts`, `openTestPg` en `pg.ts`) lo detecta: con `PRDM_TEST_NO_DB=1` (la variable que el proyecto `unit-node`/`unit-jsdom` setea automáticamente) esos helpers lanzan un error explícito en lugar de intentar conectar, indicando que el test usa BD y debe moverse a un directorio de integración. `npm run check:test-projects` complementa esto verificando que cada archivo de test pertenece a exactamente un proyecto de Vitest (ni cero ni dos) -- corre dentro del pre-push.

## Seguridad

- **Acceso:** Postgres con row level security y un rol sin privilegios; sesiones y tokens personales o de CI con permisos acotados
- **FalkorDB:** Cypher siempre parametrizado; contraseña obligatoria; un grafo por proyecto
- **Diseños:** HTML saneado y servido desde un origen aparte, sin sesión y con CSP (ADR-013)
- **Archivos en la CLI:** `packages/core/src/util/safe-fs.ts` valida realpath y rechaza symlinks que salen del repo
- **Commits:** el hook de `commit-msg` bloquea si falta `Refs: WO-xxx` en código gobernado; bypass con `PRDM_SKIP_HOOKS=1`

## Variables de Entorno

Las del servidor están documentadas en `.env.example`. Las de la CLI: `PRDM_ROOT` (fuerza la raíz del proyecto), `PRDM_TOKEN` y `PRDM_SERVER` (CI), `PRDM_BIN` (binario `prdm` de los hooks) y `PRDM_SKIP_HOOKS=1` (saltar los hooks).
