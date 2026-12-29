# Valores de partida firmes

Adaptado de `skills/taste-skill-v1` (MIT, Copyright (c) 2026 Leonxlnx). Reescrito para Centurion: un diseño no corre scripts ni carga nada de afuera.

Versión estricta, para cuando pidan un resultado decidido sin preguntas. Variación 8, movimiento 6, densidad 4.

## Tipografía y color

- Titulares apretados y contenidos; cuerpo de hasta 65 caracteres por línea.
- La fuente es la del design system; sin él, pila del sistema.
- Un acento de saturación moderada sobre neutros de una sola temperatura. Nada de negro puro ni resplandores de neón.

## Composición

- Con variación alta, evita el héroe centrado: divide en dos, o alinea a un lado con aire.
- Cuadrícula CSS antes que cálculos de flex. Altura completa con `min-height: 100dvh`.
- Las tarjetas sólo cuando la elevación comunica jerarquía; si no, filetes y espacio.
- En móvil todo cae a una columna.

## Estados y contenido

Muestra vacío, cargando (esqueleto con la forma final) y error. Sin emojis, sin frases de relleno como «revoluciona» o «sin fricciones», sin datos perfectos inventados.

## Movimiento

Sólo `transform` y `opacity`, con `prefers-reduced-motion` respetado.
