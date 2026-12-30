# Desplegar los ajustes de memoria, medir y volver atrás (WO-1260 y WO-1233, PRD-050)

Los pasos los corre una persona, en el checkout que ejecuta `prdm-server.service` (`$LIVE`). No usar
`docker compose down -v`.

## Antes

1. Fijar el checkout: `LIVE=$(systemctl --user show -p WorkingDirectory --value prdm-server.service)`.
2. Anotar el commit: `git -C "$LIVE" rev-parse HEAD`.
3. Copiar la unit instalada: `cp ~/.config/systemd/user/prdm-server.service{,.bak}`.

## Desplegar

```bash
cd "$LIVE"
git pull --ff-only
npm ci
npm run build && npm run build --workspace=@prdm/app

# Unit: el compilado, sin tsx.
sed -e "s#REPO_ROOT#$LIVE#g" -e "s#NODE_BIN#$(dirname "$(command -v node)")#g" \
  packages/server/deploy/systemd/prdm-server.service.template > ~/.config/systemd/user/prdm-server.service
systemctl --user daemon-reload

# Postgres: recrea el contenedor con los ajustes nuevos. El volumen se conserva; la base se corta unos segundos.
docker compose up -d --wait postgres
systemctl --user restart prdm-server.service
systemctl --user status prdm-server.service
```

`node` tiene que ser el 24. Si la unit instalada tenía cambios propios (`diff` contra `.bak`), volver a ponerlos.

Comprobar, porque el límite de heap y `--optimize-for-size` no se probaron con estas tareas: un export a PowerPoint,
una generación de diseño, el Árbol de un proyecto grande y `journalctl --user -u prdm-server.service -n 50`.

## Medir en reposo

Sin usuarios, sin pruebas corriendo y unos minutos después del reinicio:

```bash
npm run measure:memory -- --scenario idle --check   # sale con 1 si la app pasa de 150 MiB
```

## Presupuesto

`docs/model/memory-budget.json`:

| Clave | Qué limita | Quién lo comprueba |
|---|---|---|
| `appIdleMiB` | servidor, Postgres y grafo en reposo | `measure:memory --check`, a mano, sobre la instalación |
| `gatewayIdleMiB` | proceso Rust en reposo | `crates/server/tests/memory_budget.rs` (`cargo test`) |
| `graphPer100kNodesMiB` | datos de un grafo, por cada 100.000 nodos | `packages/core/tests/integration/memory-budget.test.ts` |

Referencia del grafo: 421 MB con 100.000 documentos de 2,5 KB (la prueba publica 10.000 y escala).

## Puerta de entrada en Rust (todavía no se instala)

La plantilla es `crates/server/deploy/prdm-gateway.service.template`. Cuando se instale:

```bash
cargo build --release
sed "s#REPO_ROOT#$LIVE#g" crates/server/deploy/prdm-gateway.service.template > ~/.config/systemd/user/prdm-gateway.service
systemctl --user daemon-reload && systemctl --user enable --now prdm-gateway.service
curl -f http://127.0.0.1:4611/_gateway/health
```

Vuelta atrás: apuntar el front (ngrok o el proxy) otra vez al puerto de Node y
`systemctl --user disable --now prdm-gateway.service`. Node no cambia. Una ruta ya migrada vuelve a Node quitando
su prefijo en la puerta y reiniciándola.

## Vuelta atrás de los ajustes de memoria

```bash
cp ~/.config/systemd/user/prdm-server.service.bak ~/.config/systemd/user/prdm-server.service
systemctl --user daemon-reload
# Postgres: quitar `command:` del servicio `postgres` en docker-compose.yml (o volver al commit anotado) y
docker compose up -d --wait postgres
systemctl --user restart prdm-server.service
```

La unit anterior corre las fuentes con `tsx`, así que no necesita compilar. No hay cambios de datos ni de esquema.
El paso a FalkorDB tiene su propia vuelta atrás en `falkordb-deploy.md`.
