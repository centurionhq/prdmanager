/**
 * Other people's carets in the Markdown tab. The page's CSP refuses `style` attributes, and jsdom does not
 * enforce it: the spy stands for the browser.
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { remoteSelections } from '../../src/collab/remote-selections.js';

describe('remoteSelections', () => {
  afterEach(() => vi.restoreAllMocks());

  it('draws a peer caret and selection without setting any style attribute, and survives a malformed one', () => {
    const doc = new Y.Doc();
    const ytext = doc.getText('body');
    ytext.insert(0, 'hello world');
    const awareness = new Awareness(doc);
    const view = new EditorView({ state: EditorState.create({ doc: ytext.toString(), extensions: [remoteSelections(ytext, awareness)] }), parent: document.body });
    const setAttribute = vi.spyOn(Element.prototype, 'setAttribute');
    const at = (index: number): unknown => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, index));

    awareness.getStates().set(7, { cursor: { anchor: null, head: null } });
    awareness.getStates().set(8, { cursor: { anchor: at(0), head: at(5) }, user: { name: 'Bea', color: 'rgb(1, 2, 3)', colorLight: 'rgb(4, 5, 6)' } });
    awareness.emit('change', [{ added: [7, 8], updated: [], removed: [] }, 'test']);

    const caret = view.dom.querySelector<HTMLElement>('.cm-ySelectionCaret');
    expect(caret?.textContent).toContain('Bea');
    expect(caret?.style.backgroundColor).toBe('rgb(1, 2, 3)');
    expect(view.dom.querySelector<HTMLElement>('.cm-ySelection')?.style.backgroundColor).toBe('rgb(4, 5, 6)');
    expect(setAttribute.mock.calls.filter(([name]) => name === 'style')).toEqual([]);
    view.destroy();
    awareness.destroy();
  });
});
