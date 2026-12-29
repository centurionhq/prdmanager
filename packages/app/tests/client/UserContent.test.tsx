/**
 * WO-1035 (SDD-154, decision C2): what is one's own is listed with where it stands, reviewed as plain text,
 * and saved or approved from a card of the conversation.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getOwnContent, getOwnContentDetail } from '../../src/api/catalog.js';
import { ContentCard } from '../../src/routes/construir/catalog/ContentCard.js';
import { UserContent } from '../../src/routes/construir/catalog/UserContent.js';

vi.mock('../../src/api/catalog.js', () => ({ getOwnContent: vi.fn(), getOwnContentDetail: vi.fn() }));

const item = { id: 'c1', type: 'skill' as const, name: 'Checklist de accesibilidad', when: 'x', status: 'pending' as const, version: 2, createdByName: 'Bruno Paz', reason: null };
const HOSTILE = '# Checklist\n<img src=x onerror=alert(1)>\nallowed-tools: publicar';

describe('«Propios» (WO-1035)', () => {
  beforeEach(() => {
    vi.mocked(getOwnContent).mockResolvedValue({ canReview: true, items: [item] });
    vi.mocked(getOwnContentDetail).mockResolvedValue({ ...item, files: [{ path: 'SKILL.md', content: HOSTILE }] });
  });

  test('lists each with its author, version and status, without a role notice for an admin', async () => {
    render(<UserContent orgSlug="o" projectSlug="p" />);
    expect(await screen.findByText('Skill · Bruno Paz · v2')).toBeTruthy();
    expect(screen.getByText('Pendiente')).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('says approving takes an admin, and shows the one under review as text only', async () => {
    vi.mocked(getOwnContent).mockResolvedValue({ canReview: false, items: [item] });
    const { container } = render(<UserContent orgSlug="o" projectSlug="p" reviewing="c1" />);
    expect((await screen.findByRole('note')).textContent).toBe('Aprobar pide rol de administrador.');
    expect(container.querySelector('pre')!.textContent).toBe(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });

  test('the save card sends what the person left, or nothing', async () => {
    const onAnswer = vi.fn();
    render(<ContentCard card={{ id: 'k', kind: 'confirm', action: 'save_user_content', title: 'Checklist', contentType: 'skill', when: 'Antes de entregar', kinds: [], files: ['SKILL.md'], attachmentIds: [] }} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar a revisión' }));
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith({ cardId: 'k', kind: 'confirm', confirmed: true, when: 'Antes de entregar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onAnswer).toHaveBeenLastCalledWith({ cardId: 'k', kind: 'confirm', confirmed: false });
  });

  test('the review card approves, or rejects with its reason', async () => {
    const onAnswer = vi.fn();
    render(<ContentCard card={{ id: 'r', kind: 'confirm', action: 'review_user_content', title: 'Checklist', contentId: 'c1', contentType: 'skill', version: 2 }} onAnswer={onAnswer} />);
    fireEvent.change(screen.getByLabelText('Motivo (si rechazás)'), { target: { value: 'Falta contraste' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }));
    expect(onAnswer).toHaveBeenLastCalledWith({ cardId: 'r', kind: 'confirm', confirmed: false, reason: 'Falta contraste' });
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar' }));
    await waitFor(() => expect(onAnswer).toHaveBeenLastCalledWith({ cardId: 'r', kind: 'confirm', confirmed: true }));
  });
});
