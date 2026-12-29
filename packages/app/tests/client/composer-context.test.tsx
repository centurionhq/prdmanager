/** SDD-163 E-9: picking an element keeps the keyboard on the board, where its bar is; anything else brings it to the field. */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatComposer } from '../../src/components/ChatComposer/ChatComposer';

const composer = (keepFocus?: boolean) => <ChatComposer onSend={() => {}} placeholder="Escribí" context={{ label: 'Diseño: Panel', onRemove: () => {}, keepFocus }} />;

describe('ChatComposer context', () => {
  it('takes the keyboard when something is chosen to talk about', () => {
    render(composer());
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });

  it('leaves it where it was when the context asks for that', () => {
    render(composer(true));
    expect(document.activeElement).not.toBe(screen.getByRole('textbox'));
  });
});
