/**
 * Other people's carets and selections in CodeMirror, and publishing this one. It stands in for
 * `yRemoteSelections` of `y-codemirror.next` 0.3.6, whose caret is built with a `style` attribute that this
 * app's CSP (`style-src` with a nonce) refuses. Same classes and theme.
 */
import { Annotation, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { yRemoteSelectionsTheme } from 'y-codemirror.next';
import type { Awareness } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { editorMessages } from '../editor/editor.messages.js';

const peersChanged = Annotation.define<boolean>();

class CaretWidget extends WidgetType {
  constructor(
    private readonly color: string,
    private readonly name: string,
  ) {
    super();
  }

  override eq(other: CaretWidget): boolean {
    return other.color === this.color && other.name === this.name;
  }

  toDOM(): HTMLElement {
    const element = (className: string): HTMLElement => Object.assign(document.createElement('div'), { className });
    const caret = Object.assign(document.createElement('span'), { className: 'cm-ySelectionCaret' });
    // Through the CSSOM, which the CSP allows.
    caret.style.backgroundColor = this.color;
    caret.style.borderColor = this.color;
    const label = element('cm-ySelectionInfo');
    label.textContent = this.name;
    caret.append('\u2060', element('cm-ySelectionCaretDot'), '\u2060', label, '\u2060');
    return caret;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** `null` for anything that does not point into `ytext`: the value is another client's. */
function indexIn(ytext: Y.Text, position: unknown): number | null {
  try {
    const absolute = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(position), ytext.doc!);
    return absolute?.type === ytext ? absolute.index : null;
  } catch {
    return null;
  }
}

function peerDecorations(ytext: Y.Text, awareness: Awareness, length: number): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  awareness.getStates().forEach((state, clientId) => {
    if (clientId === awareness.clientID) return;
    const cursor = state.cursor as { anchor?: unknown; head?: unknown } | null | undefined;
    if (!cursor?.anchor || !cursor.head) return;
    const anchor = indexIn(ytext, cursor.anchor);
    const head = indexIn(ytext, cursor.head);
    if (anchor === null || head === null || Math.max(anchor, head) > length) return;
    const user = (state.user ?? {}) as { name?: string; color?: string; colorLight?: string };
    const color = user.color ?? '#30bced';
    if (anchor !== head) {
      // CodeMirror writes a decoration's `style` through the CSSOM.
      const mark = Decoration.mark({ class: 'cm-ySelection', attributes: { style: `background-color: ${user.colorLight ?? `${color}33`}` } });
      ranges.push(mark.range(Math.min(anchor, head), Math.max(anchor, head)));
    }
    ranges.push(Decoration.widget({ widget: new CaretWidget(color, user.name ?? editorMessages().collaborator), side: head > anchor ? -1 : 1 }).range(head));
  });
  return Decoration.set(ranges, true);
}

function publishOwnCursor(ytext: Y.Text, awareness: Awareness, view: EditorView): void {
  // Only with the focus: the preview tab publishes the same field while this view is hidden.
  if (!view.hasFocus || awareness.getLocalState() === null) return;
  const { anchor, head } = view.state.selection.main;
  const cursor = {
    anchor: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, anchor)),
    head: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, head)),
  };
  if (JSON.stringify(awareness.getLocalState()?.cursor) !== JSON.stringify(cursor)) awareness.setLocalStateField('cursor', cursor);
}

export function remoteSelections(ytext: Y.Text, awareness: Awareness): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private readonly listener: (changes: { added: number[]; updated: number[]; removed: number[] }) => void;

      constructor(view: EditorView) {
        this.decorations = peerDecorations(ytext, awareness, view.state.doc.length);
        this.listener = ({ added, updated, removed }) => {
          if ([...added, ...updated, ...removed].some((id) => id !== awareness.clientID)) view.dispatch({ annotations: peersChanged.of(true) });
        };
        awareness.on('change', this.listener);
      }

      update(update: ViewUpdate): void {
        publishOwnCursor(ytext, awareness, update.view);
        this.decorations = peerDecorations(ytext, awareness, update.state.doc.length);
      }

      destroy(): void {
        awareness.off('change', this.listener);
      }
    },
    { decorations: (value) => value.decorations },
  );
  return [yRemoteSelectionsTheme, plugin];
}
