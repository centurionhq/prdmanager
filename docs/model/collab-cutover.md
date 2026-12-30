# Pasar la colaboración a Rust, y volver a Node (WO-1349, PRD-050)

Lo corre una persona en el checkout que ejecutan las units (`$LIVE`). El dueño por defecto es `node`; nada de
esto se activa solo. No hay cambios de datos: los dos servidores leen y escriben las mismas filas.

## Antes (una vez)

1. La puerta en Rust ya está delante de Node (`gateway-deploy.md`).
2. `cargo build --release` (deja `prdm-server` y `prdm-collab`) y la migración 0113 aplicada.
3. En `.env`: `PRDM_COLLAB_INTERNAL_SECRET=$(openssl rand -hex 32)` (sin comillas ni comentarios en la línea).
4. Instalar `crates/server/deploy/prdm-collab.service.template` como
   `~/.config/systemd/user/prdm-collab.service`, con `REPO_ROOT` reemplazado. No habilitarla.

## Corte

```sh
scripts/collab-cutover.sh rust
```

Arranca `prdm-collab`, comprueba su API interna, para Node (que guarda lo que tiene abierto), cambia el dueño,
apunta `/collab` y la API interna desde la puerta (`prdm-gateway.service.d/collab.conf`) y arranca Node, que al
arrancar lee el dueño y queda sin Hocuspocus. Node está parado unos segundos; los editores reconectan solos y
reenvían lo que no se les había confirmado.

Comprobar: abrir un documento en dos navegadores y escribir; comentar; guardar y restaurar una versión; pedir un
cambio al agente; quitar a un miembro de prueba y ver que se le cierra el documento.

## Rutas que necesitan el documento vivo (WO-1364)

Después del corte, y apagado por defecto: pedir revisión, archivar, crear y restaurar versiones, blame,
comentarios, cerrar y forzar el cierre de una feature y aceptar o rechazar propuestas pueden responderse en la
puerta, sin Node. Con `cargo build --release` del mismo commit y el código de Node al día en `$LIVE`:

```sh
scripts/collab-cutover.sh livedoc
```

Escribe `PRDM_GATEWAY_LIVEDOC=1` en `prdm-gateway.service.d/livedoc.conf` y en
`prdm-server.service.d/livedoc.conf`, y reinicia `prdm-collab`, la puerta y Node. La puerta pasa a responder esas
rutas y no las reenvía; Node, con `PRDM_NODE_OFF=ported`, les contesta 501. No va en `.env`: la vuelta atrás borra
los dos archivos, y con Node de dueño estas rutas fallarían en la puerta. El límite de comentarios por minuto se
cuenta en la puerta.

Para apagarlo sin volver a Node: borrar los dos `livedoc.conf`, `systemctl --user daemon-reload` y reiniciar
`prdm-gateway.service` y `prdm-server.service`.

## Vuelta atrás

```sh
scripts/collab-cutover.sh node
```

Sirve desde cualquier paso en que el corte haya fallado.

## Puertos

| Puerto | Qué | Quién lo usa |
|---|---|---|
| `127.0.0.1:4612` | `/collab` de `prdm-collab` | la puerta |
| `127.0.0.1:4613` | API interna, con secreto | Node y la puerta. Nunca publicarlo |

## Cómo funciona con Rust de dueño

- Node: comentarios, blame, versiones, revisión, archivo, propuestas, cierre de features y el agente usan la API
  interna (`collab/remote-collab-documents.ts`). La `revision` es el `seq` de `doc_updates`.
- La puerta: una escritura que llega a un documento con copia de trabajo ya no va a Node. Deja los campos en
  `pending_editable_patch` dentro de su transacción y le avisa a `prdm-collab`; si el aviso falla, se aplican al
  cargar el documento.
- Revocación: quitar un miembro, cambiar su rol o archivar cierra la conexión al momento; cerrar una sesión corta
  el socket, que no vuelve sin sesión. Si el aviso no llega (se reintenta 3 veces), la revalidación de cada minuto
  la cierra igual.

## Límites conocidos

- Ver «Sin verificar» y «Lo que queda sin corregir» en `collab-go-no-go.md`.
