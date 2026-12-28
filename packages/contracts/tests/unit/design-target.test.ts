/** WO-1160 — what a message points at on the canvas, a shared-style change, and what the turn says about it. */
import { describe, expect, test } from 'vitest';
import {
  construirEventSchema,
  construirTargetSchema,
  designElementTargetSchema,
  designScopeTargetSchema,
  designVariableChangesSchema,
  DESIGN_VARIABLES_MAX_CHANGES,
  sendConstruirMessageInputSchema,
} from '../../src/index.js';

const designId = '3f0b9a5e-9a4e-4d0a-8d55-0f6f0c1f9c11';
const element = { designId, path: 'screens/login.html', elementId: 'a1b2c3' };

describe('the target of a message', () => {
  test('a target without an element is the whole design', () => {
    expect(designScopeTargetSchema.parse({ designId })).toEqual({ designId });
    expect(construirTargetSchema.parse({ designId })).toEqual({ designId });
    expect(sendConstruirMessageInputSchema.parse({ message: 'cambiá el acento', target: { designId } }).target).toEqual({ designId });
  });

  test('an element target keeps naming its screen and element', () => {
    expect(designElementTargetSchema.parse(element)).toEqual(element);
    expect(construirTargetSchema.parse(element)).toEqual(element);
  });

  test.each([
    ['a design id that is not one', { designId: 'x' }],
    ['a screen without an element', { designId, path: 'index.html' }],
    ['an element without a screen', { designId, elementId: 'a1' }],
    ['a path outside the design', { ...element, path: '../index.html' }],
    ['a path that is not a screen', { ...element, path: 'styles.css' }],
    ['an element id with spaces', { ...element, elementId: 'a b' }],
    ['an extra field', { designId, orgId: 'x' }],
  ])('refuses %s instead of dropping it', (_name, target) => {
    expect(sendConstruirMessageInputSchema.safeParse({ message: 'hola', target }).success).toBe(false);
  });

  test('a message without a target is what it was', () => {
    expect(sendConstruirMessageInputSchema.parse({ message: 'hola' })).toEqual({ message: 'hola' });
  });
});

describe('a change of shared styles', () => {
  const change = { name: '--accent', value: '#ff0066' };

  test(`takes from 1 to ${DESIGN_VARIABLES_MAX_CHANGES} variables`, () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `--v${index}`, value: '1px' }));
    expect(designVariableChangesSchema.safeParse(many(DESIGN_VARIABLES_MAX_CHANGES)).success).toBe(true);
    expect(designVariableChangesSchema.safeParse(many(DESIGN_VARIABLES_MAX_CHANGES + 1)).success).toBe(false);
    expect(designVariableChangesSchema.safeParse([]).success).toBe(false);
  });

  test.each([
    ['a name that is not a variable', [{ name: 'color', value: 'red' }]],
    ['a name with a space', [{ name: '--a b', value: 'red' }]],
    ['an empty value', [{ name: '--accent', value: '' }]],
    ['a huge value', [{ name: '--accent', value: 'a'.repeat(201) }]],
    ['the same variable twice', [change, change]],
  ])('refuses %s', (_name, changes) => {
    expect(designVariableChangesSchema.safeParse(changes).success).toBe(false);
  });
});

describe('what the turn says about a design', () => {
  const edit = {
    designId,
    revision: 4,
    screens: ['index.html', 'login.html'],
    variables: [{ name: '--accent', value: '#ff0066', previous: ['#0055ff'] }],
    literals: [{ value: '#0055ff', count: 2 }],
  };

  test('that it is changing, with the screens', () => {
    const event = { type: 'design_progress', designId, status: 'working', screens: ['index.html'] };
    expect(construirEventSchema.parse(event)).toEqual(event);
  });

  test('what changed, in one revision', () => {
    expect(construirEventSchema.parse({ type: 'design_edit', edit })).toEqual({ type: 'design_edit', edit });
  });

  test('refuses a screen path that leaves the design', () => {
    expect(construirEventSchema.safeParse({ type: 'design_edit', edit: { ...edit, screens: ['../x.html'] } }).success).toBe(false);
  });
});
