/**
 * Shared by the two Construir journeys (WO-917): the scripted model, and a whole turn-by-turn pass through the
 * real screen -- idea, question card, confirmation, draft written live, restore, change, undo and publish.
 * The model is `FakeLlmClient`; nothing here reaches a real one. Set `E2E_SHOTS_DIR` to also save screenshots.
 */
import { expect, type Page } from '@playwright/test';
import type { FakeLlmScript } from '../../src/agent/fake-llm-client.js';
import type { LlmEvent } from '../../src/agent/llm-client.js';
import { expectNoViolations } from './accessibility-helpers.js';

export const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
] as const;

let callCount = 0;

function says(text: string): LlmEvent[] {
  return [{ type: 'token', text }, { type: 'done', finishReason: 'stop' }];
}

function calls(...toolCalls: { name: string; args?: unknown }[]): LlmEvent[] {
  return [
    ...toolCalls.map((call): LlmEvent => ({ type: 'tool_call', toolCall: { id: `call_${(callCount += 1)}`, name: call.name, argumentsJson: JSON.stringify(call.args ?? {}) } })),
    { type: 'done', finishReason: 'tool_calls' },
  ];
}

export interface Draft {
  kind: 'BC' | 'PRD';
  title: string;
  idea: string;
  initiativeId?: string;
  sections: readonly string[];
  /** The section the second request rewrites. */
  changed: string;
  /** The feedback the person picks to justify it, when confirming the card does not link it. */
  justifiedBy?: string;
}

const written = (section: string) => `Lo que contaste sobre ${section.toLowerCase()}.`;
const rewritten = (section: string) => `Versión nueva de ${section.toLowerCase()}.`;
const BY_HAND = 'Revisado a mano.';

/** The model's turns for one pass of {@link buildAndPublish}. */
export function scriptFor(draft: Draft): FakeLlmScript {
  return [
    calls({ name: 'ask_user', args: { questions: [{ id: 'q1', prompt: '¿Quién lo sufre?', options: [{ id: 'a', label: 'El equipo' }, { id: 'b', label: 'El cliente' }], recommendedOptionId: 'a' }] } }),
    calls(
      ...(draft.initiativeId ? [{ name: 'list_approved_initiatives' }] : []),
      { name: 'propose_draft', args: { documentKind: draft.kind, title: draft.title, ...(draft.initiativeId ? { initiativeId: draft.initiativeId } : {}) } },
    ),
    // The research the server launches when the draft is created: both journeys seed evidence.
    calls({ name: 'record_evidence', args: { records: [] } }),
    calls(
      { name: 'set_plan', args: { tasks: [{ id: 't1', title: 'Escribir el borrador', status: 'done' }] } },
      {
        name: 'edit_draft',
        args: {
          summary: 'Escribe el borrador',
          edits: draft.sections.map((section) => ({ expectedText: `## ${section}`, occurrence: 0, replacement: `## ${section}\n\n${written(section)}` })),
        },
      },
      { name: 'check_requirements' },
    ),
    says('El borrador está escrito.'),
    calls({ name: 'edit_draft', args: { summary: `Reescribe ${draft.changed}`, edits: [{ expectedText: written(draft.changed), replacement: rewritten(draft.changed) }] } }),
    says('Cambié esa parte.'),
  ];
}

/** Picks what the person came to do on the Planta's entry band; the profile stays saved between runs. */
export async function chooseProfile(page: Page, plate: RegExp): Promise<void> {
  const chooser = page.getByRole('button', { name: plate });
  const change = page.getByRole('region', { name: 'Tu próximo paso' }).getByRole('button', { name: 'Cambiar' });
  await expect(chooser.or(change)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await chooser.click();
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${name}-${page.viewportSize()!.width}.png` });
}

/** At 375 px conversation and document are two views; at 1440 both are on screen. */
async function show(page: Page, view: 'Conversación' | 'Documento'): Promise<void> {
  if (page.viewportSize()!.width < 768) await page.getByRole('tab', { name: new RegExp(`^${view}`) }).click();
}

async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

const UNJUSTIFIED = 'Falta la justificación: un feedback o un artefacto que respalde este documento.';

/** The person says what justifies it from the document pane: at 1440 picking a registered feedback, at 375 in
 * their own words. */
async function justify(page: Page, prefix: string, feedbackId: string): Promise<void> {
  const publish = page.getByRole('button', { name: 'Revisar y publicar' });
  await expect(publish).toBeDisabled();
  await page.getByRole('button', { name: 'Justificar', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Qué justifica este caso de negocio' });
  await expect(picker.getByRole('checkbox', { name: new RegExp(feedbackId) })).toBeVisible();
  await expectNoViolations(page, `${prefix} justification`);
  await expectNoOverflow(page);
  await shot(page, `${prefix}-7b-justificar`);
  if (page.viewportSize()!.width < 768) {
    await picker.getByRole('textbox', { name: 'Contalo con tus palabras' }).fill('El depósito avisa tarde y los clientes preguntan cada semana.');
    await picker.getByRole('button', { name: 'Registrar y usar' }).click();
  } else {
    await picker.getByRole('checkbox', { name: new RegExp(feedbackId) }).check();
    await picker.getByRole('button', { name: 'Usar como justificación' }).click();
  }
  await expect(picker).toBeHidden();
  await expect(page.getByText('Listo para publicar')).toBeVisible();
  await expect(page.getByText('Justificado por')).toBeVisible();
  await expect(publish).toBeEnabled();
  await expectNoOverflow(page);
  await shot(page, `${prefix}-7c-justificado`);
}

/** Retomar from the empty screen: the person's own conversations are listed there. */
async function reopenFromList(page: Page, draft: Draft, prefix: string): Promise<void> {
  await page.getByRole('button', { name: 'Nueva conversación' }).click();
  const list = page.getByRole('region', { name: 'Tus conversaciones' });
  const row = list.getByRole('button', { name: new RegExp(draft.idea) }).first();
  await expect(row).toBeVisible();
  await expectNoViolations(page, `${prefix} conversations`);
  await expectNoOverflow(page);
  await shot(page, `${prefix}-4c-conversaciones`);
  await row.click();
  await expect(page.getByRole('log', { name: 'Conversación' })).toContainText('¿Quién lo sufre? El equipo');
}

/** Explores the section and takes it as what the next message is about. */
async function useAsContext(page: Page, draft: Draft, prefix: string): Promise<void> {
  await show(page, 'Documento');
  await page.getByRole('button', { name: `Explorar la sección ${draft.changed}` }).click();
  await expect(page.getByRole('heading', { name: draft.changed })).toBeFocused();
  await expectNoViolations(page, `${prefix} section`);
  await expectNoOverflow(page);
  await shot(page, `${prefix}-4d-explorar`);
  await page.getByRole('button', { name: 'Usar como contexto' }).click();
  await expect(page.getByText(`Sección: ${draft.changed}`)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Mensaje' })).toBeFocused();
  await expectNoViolations(page, `${prefix} context`);
  await expectNoOverflow(page);
  await shot(page, `${prefix}-4e-contexto`);
  await show(page, 'Documento');
  await page.getByRole('button', { name: 'Ver todo el documento' }).click();
  await show(page, 'Conversación');
}

/** The person rewrites a section themselves, on the live text. */
async function editByHand(page: Page, draft: Draft, prefix: string): Promise<void> {
  await page.getByRole('button', { name: `Explorar la sección ${draft.changed}` }).click();
  await page.getByRole('button', { name: 'Editar' }).click();
  await page.getByRole('textbox', { name: 'Texto de la sección' }).fill(`${written(draft.changed)} ${BY_HAND}`);
  await shot(page, `${prefix}-7a-editar`);
  await expectNoViolations(page, `${prefix} editing`);
  await expectNoOverflow(page);
  await page.getByRole('button', { name: 'Guardar' }).click();
  await page.getByRole('button', { name: 'Ver todo el documento' }).click();
  await expect(page.getByRole('region', { name: 'Contenido del documento' })).toContainText(BY_HAND);
}

/** From the empty Construir screen to a published document. Returns its docId. */
export async function buildAndPublish(page: Page, draft: Draft): Promise<string> {
  const prefix = draft.kind.toLowerCase();
  const chip = draft.kind === 'BC' ? 'Caso de negocio' : 'PRD';
  await expect(page.getByRole('heading', { level: 1, name: '¿Qué querés construir o diseñar?' })).toBeVisible();
  await expect(page.getByRole('button', { name: chip, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expectNoViolations(page, `${prefix} entry`);
  await shot(page, `${prefix}-1-entrada`);

  const message = page.getByRole('textbox', { name: 'Mensaje' });
  await message.fill(draft.idea);
  await message.press('Enter');

  await expect(page.getByText('¿Quién lo sufre?')).toBeVisible();
  await shot(page, `${prefix}-2-preguntas`);
  await page.getByRole('button', { name: /^El equipo/ }).click();
  await page.getByRole('button', { name: 'Responder' }).click();

  await expect(page.getByRole('button', { name: 'Crear borrador' })).toBeVisible();
  // The model got only the option's position; the person reads the question and what they chose.
  const thread = page.getByRole('log', { name: 'Conversación' });
  await expect(thread).toContainText('¿Quién lo sufre? El equipo');
  await expect(thread).not.toContainText('opción 1');
  await show(page, 'Documento');
  await expect(page.getByRole('heading', { name: 'Todavía no hay documento' })).toBeVisible();
  await show(page, 'Conversación');
  await shot(page, `${prefix}-3-confirmacion`);
  await page.getByRole('button', { name: 'Crear borrador' }).click();

  await expect(page.getByText('El borrador está escrito.')).toBeVisible();
  await expect(thread).toContainText(`Sí, creá el borrador del ${draft.kind === 'BC' ? 'caso de negocio' : 'PRD'} «${draft.title}».`);
  await show(page, 'Documento');
  const body = page.getByRole('region', { name: 'Contenido del documento' });
  await expect(body).toContainText(written(draft.changed));
  // The agent may not set what justifies a document, so that one stays pending for the person.
  await expect(page.getByText(draft.justifiedBy ? UNJUSTIFIED : 'Listo para publicar')).toBeVisible();
  // The document reads in the page's own ink at both widths.
  await expect(body).toHaveCSS('color', await page.evaluate(() => getComputedStyle(document.body).color));
  // One call that wrote every section is told, and undone, in one place.
  await expect(body.getByRole('button', { name: /^Deshacer todo el cambio/ })).toHaveCount(1);
  await expect(body.getByRole('group', { name: /^Cambio del agente en / })).toHaveCount(draft.sections.length);
  await shot(page, `${prefix}-4-borrador`);

  // Retomar: the address carries the conversation, so reloading brings thread, changes and draft back.
  await page.reload();
  const changes = page.getByRole('region', { name: 'Cambios del agente' });
  await show(page, 'Conversación');
  await expect(page.getByText(draft.idea).first()).toBeVisible();
  await expect(thread).toContainText('¿Quién lo sufre? El equipo');
  await expect(thread).toContainText(new RegExp(`Confirmé: se creó el borrador ${draft.kind}-\\d+ «${draft.title}»\\.`));
  await expect(thread).not.toContainText('opción 1');
  await thread.evaluate((log) => (log.scrollTop = 0));
  await shot(page, `${prefix}-4b-respuestas-al-retomar`);
  await reopenFromList(page, draft, prefix);
  await useAsContext(page, draft, prefix);
  // One call, one row, one undo, whatever the number of sections it wrote.
  await expect(changes.getByRole('button', { name: /^Deshacer: Escribe el borrador/ })).toHaveCount(1);

  await message.fill('Cambiá esa parte');
  await message.press('Enter');
  await expect(page.getByText('Cambié esa parte.')).toBeVisible();
  await show(page, 'Documento');
  await expect(body).toContainText(rewritten(draft.changed));
  await show(page, 'Conversación');
  await shot(page, `${prefix}-5-cambio`);
  // Undone from the document at 375 px and from the conversation at 1440: both ways, same change.
  if (page.viewportSize()!.width < 768) {
    await show(page, 'Documento');
    const mark = page.getByRole('group', { name: `Cambio del agente en ${draft.changed}` });
    await expect(mark).toContainText(`Reescribe ${draft.changed}`);
    await expectNoViolations(page, `${prefix} marked change`);
    await shot(page, `${prefix}-5b-marcado-en-documento`);
    await mark.getByRole('button', { name: `Deshacer en ${draft.changed}: Reescribe ${draft.changed}` }).click();
    await expect(body).not.toContainText(rewritten(draft.changed));
    await show(page, 'Conversación');
  } else {
    await shot(page, `${prefix}-5b-marcado-en-documento`);
    await changes.getByRole('button', { name: `Deshacer: Reescribe ${draft.changed}` }).click();
  }
  await expect(changes.getByText('Deshecho')).toBeVisible();
  await expectNoViolations(page, `${prefix} conversation`);
  await expectNoOverflow(page);
  await shot(page, `${prefix}-6-deshecho`);

  await show(page, 'Documento');
  await expect(body).toContainText(written(draft.changed));
  await expect(body).not.toContainText(rewritten(draft.changed));
  await expectNoViolations(page, `${prefix} document`);
  await expectNoOverflow(page);
  await shot(page, `${prefix}-7-documento`);
  await editByHand(page, draft, prefix);

  if (draft.justifiedBy) await justify(page, prefix, draft.justifiedBy);
  await page.getByRole('button', { name: 'Revisar y publicar' }).click();
  // The full editor opens inside the pane, on the same address and conversation (WO-1227).
  await expect(page).toHaveURL(/\/construir\?conversacion=[^&]+&panel=validacion$/);
  const docId = (await page.locator('p', { hasText: /^(BC|PRD)-\d+ · / }).textContent())!.split(' ')[0]!;
  await expect(page.getByRole('tab', { name: 'Validación' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Solicitar revisión' }).click();
  await expect(page.locator('p', { hasText: /in_review/ })).toBeVisible();
  await page.getByRole('button', { name: 'Publicar' }).click();
  await page.getByRole('button', { name: /^Publicar versión \d+$/ }).click();
  await expect(page.locator('p', { hasText: /published/ })).toBeVisible();
  await shot(page, `${prefix}-8-publicado`);
  return docId;
}
