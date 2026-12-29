// @vitest-environment jsdom
/** A screen chooses its tag names: none of them may put a bracket in what is sent, which would end the fence. */
import { describe, expect, it } from 'vitest';
import { annotationSuffix, noted, type Screen } from '../../src/routes/construir/annotations.js';
import { layersOf } from '../../src/routes/construir/element/design-layers.js';

/** The shape the server fences as data (`agent/design-context.ts`). */
const FENCED = /\n\n\[Anotaciones sobre «([^«»\n]*)»\]\n([^[\]]*)$/;

describe('a tag named after a property of every object', () => {
  const layers = layersOf('<body><constructor data-cn-id="c">Hola</constructor></body>');

  it('is named as any unknown tag', () => {
    expect(layers[0]).toMatchObject({ name: 'Contenedor «Hola»', label: 'elemento constructor «Hola»' });
  });

  it('keeps what is marked inside the fence', () => {
    const screen: Screen = { designId: 'd', title: 'Alta', path: 'index.html', layers, rects: [{ elementId: 'c', x: 0, y: 0, width: 10, height: 10 }] };
    expect(annotationSuffix(noted([], screen, { x: 1, y: 1 }, 'acá'))).toMatch(FENCED);
  });
});
