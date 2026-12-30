# html5ever vendorizado

- Origen: <https://static.crates.io/crates/html5ever/html5ever-0.36.1.crate>
- sha256 del `.crate`: `6452c4751a24e1b99c3260d505eaeee76a050573e61f30ac2c924ddc7236f01e`
- Licencia: MIT o Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE` junto al código).

## Qué cambia respecto del original

- `prdm.patch` es todo el cambio de código: avisa al árbol de cada elemento que sale de la pila y le pasa el
  token de origen de cada elemento, para poder dar las posiciones que da parse5. Los puntos tocados llevan
  esa intención; el diff es la referencia.
- Del paquete se quitaron `examples/`, `benches/`, `data/` y `Cargo.toml.orig`, y del `Cargo.toml` las
  secciones `[[example]]`, `[[bench]]` y `[dev-dependencies]`.

## Cómo rehacerlo

```sh
tar -xzf html5ever-0.36.1.crate
patch -d html5ever-0.36.1 -p2 < prdm.patch
```

## Reglas

- Es código nuestro: las correcciones de seguridad de upstream se traen a mano y hay que mirarlas.
- La versión va atada a parse5 8.1.1. Desde 0.38 html5ever lee `<select>` de otra manera: no se sube una
  sin la otra, y nunca sin el diferencial (`crates/design-html/tests/differential.rs`).
