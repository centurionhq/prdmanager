/**
 * WO-989: what a person types before the live document has arrived can be overwritten by what the first sync
 * brings. The editor takes no input until then.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CollabEditor } from '../../src/components/CollabEditor.js';
import { FrontmatterForm } from '../../src/components/FrontmatterForm.js';
import * as collabContext from '../../src/collab/collab-document-context.js';

function mockContext(document: Y.Doc, synced: boolean) {
  vi.spyOn(collabContext, 'useCollabDocumentContext').mockReturnValue({
    provider: { document, awareness: null, on: () => {}, off: () => {} } as never,
    state: { status: 'connected', synced, saved: synced, closedByServer: false, scope: null, presence: [] },
    orgSlug: 'acme',
    projectSlug: 'web',
    docId: 'BC-001',
    editorView: null,
    setEditorView: () => {},
  });
}

const subject = { orgRole: 'member', projectRole: 'editor' } as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('editor before the first sync (WO-989)', () => {
  it('never takes a value that the first sync would throw away', async () => {
    const local = new Y.Doc({ gc: false });
    local.clientID = 1;
    const server = new Y.Doc({ gc: false });
    server.clientID = 2;
    server.getMap('fm').set('title', 'Del servidor');
    mockContext(local, false);
    render(<FrontmatterForm kind="BC" />);
    const title = screen.getByLabelText('Título') as HTMLInputElement;

    await userEvent.type(title, 'Mío');
    const typed = title.value;
    Y.applyUpdate(local, Y.encodeStateAsUpdate(server));

    expect(typed).toBe('');
    expect(title.disabled).toBe(true);
    expect(local.getMap('fm').get('title')).toBe('Del servidor');
  });

  it('takes input again once synced', async () => {
    const doc = new Y.Doc({ gc: false });
    mockContext(doc, true);
    render(<FrontmatterForm kind="BC" />);

    await userEvent.type(screen.getByLabelText('Título'), 'Mío');

    expect(doc.getMap('fm').get('title')).toBe('Mío');
  });

  it('mounts no writable body editor until synced', () => {
    mockContext(new Y.Doc({ gc: false }), false);
    const { container } = render(<CollabEditor subject={subject} />);

    expect(container.querySelectorAll('[contenteditable="true"]')).toHaveLength(0);
    expect(screen.getByText('Cargando editor…')).toBeTruthy();
  });

  it('mounts the body editor once synced', () => {
    mockContext(new Y.Doc({ gc: false }), true);
    const { container } = render(<CollabEditor subject={subject} />);

    expect(container.querySelector('.cm-content[contenteditable="true"]')).not.toBeNull();
    expect(screen.queryByText('Cargando editor…')).toBeNull();
  });
});
