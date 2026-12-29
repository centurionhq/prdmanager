# Dispositivos en 3D con CSS

Adaptado de `skills/mockup-device-3d` (Apache-2.0, nexu-io/html-anything; inspirado en heygen-com/hyperframes (Apache-2.0)). Reescrito para Centurion: un diseño no corre scripts ni carga nada de afuera.

Para mostrar una app o un sitio dentro de un teléfono y una notebook dibujados con CSS.

- Lienzo 1920 × 1080 con un fondo neutro en degradado suave y el suelo apenas reflejado.
- Teléfono a un lado: `transform: rotateY(-12deg) rotateX(4deg)` con `perspective` en el contenedor, marco de 4 px y pantalla de radio grande.
- Notebook opcional al otro, algo más chica, con `rotateY(8deg)`; la base se sugiere con sombras, sin teclas.
- Dos o tres elipses de luz translúcida sobre el vidrio.
- La pantalla lleva una interfaz real hecha con el contenido del pedido, a tamaño de móvil; nunca texto de relleno ni imágenes remotas.
- Un epígrafe arriba y el nombre del producto abajo a un lado.
- Si gira, que sea lento, con CSS y apagado con movimiento reducido.
