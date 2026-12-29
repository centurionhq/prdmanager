/**
 * WO-988: what blocks publishing is said in Spanish. The messages are produced by the real publication rules,
 * so a reworded rule fails here instead of reaching the screen in English.
 */
import { describe, expect, test } from 'vitest';
import { checkLifecycle, parseDocument, type ParsedDoc } from '../../../core/src/index.js';
import { requirementText } from '../../src/routes/construir/requirement-text.js';

function doc(id: string, type: string, extra = '', body = '', status = 'draft'): ParsedDoc {
  const parsed = parseDocument(`---\nid: ${id}\ntype: ${type}\ntitle: "t"\nstatus: ${status}\n${extra}---\n\n${body}\n`, `docs/${id}.md`);
  if (!parsed?.ok) throw new Error(`bad fixture ${id}`);
  return parsed.doc;
}

const spanish = (docs: ParsedDoc[], id: string) =>
  checkLifecycle(docs, { grandfathered: [], mode: 'publish' })
    .filter((issue) => issue.nodeId === id && issue.severity === 'error')
    .map((issue) => requirementText({ code: 'lifecycle', message: issue.message }));

const PRD_BODY = '## Problema\n## Alcance\n## Personas y trabajos\n## Métrica de éxito\n## Features derivadas';

describe('requirementText (WO-988)', () => {
  test('a BC with no justification and missing sections', () => {
    expect(spanish([doc('BC-001', 'BC', '', '## Problema')], 'BC-001')).toEqual([
      'Falta la justificación: un feedback o un artefacto que respalde este documento.',
      'Faltan secciones: Impacto esperado, Métrica de éxito, Costo estimado.',
    ]);
  });

  test('the business case a PRD hangs from', () => {
    expect(spanish([doc('PRD-001', 'PRD', '', PRD_BODY)], 'PRD-001')).toEqual(['Falta vincular un caso de negocio aprobado.']);
    const feedback = doc('FB-001', 'FB', 'root: true\n');
    expect(spanish([feedback, doc('PRD-001', 'PRD', 'justified_by: ["FB-001"]\n', PRD_BODY)], 'PRD-001')).toEqual(['La justificación no incluye un caso de negocio.']);
    const bc = doc('BC-002', 'BC', 'justified_by: ["FB-001"]\n');
    expect(spanish([feedback, bc, doc('PRD-001', 'PRD', 'justified_by: ["BC-002"]\n', PRD_BODY)], 'PRD-001')).toEqual(['El caso de negocio BC-002 todavía no está aprobado.']);
  });

  test.each([
    ['broken_link', 'JUSTIFIED_BY links to missing FB-009', 'Vincula a FB-009, que no existe o todavía no está publicado.'],
    ['invalid_link_target', 'JUSTIFIED_BY must target a Feedback or Artifact or Feature, got Blueprint (SDD-001)', 'El vínculo con SDD-001 apunta a un tipo de documento que no corresponde.'],
    ['schema', 'justified_by: Expected array, received string', 'El encabezado del documento tiene un valor no válido. Revisalo en el editor completo.'],
    ['invalid_content', 'no frontmatter', 'El encabezado del documento tiene un valor no válido. Revisalo en el editor completo.'],
    ['forbidden_field', 'status is managed by the server', 'El encabezado tiene un campo que no se puede escribir a mano. Quitalo en el editor completo.'],
    ['something_new', 'Some English sentence', 'Hay un requisito sin cumplir (something_new). Revisalo en el editor completo.'],
  ])('%s', (code, message, expected) => {
    expect(requirementText({ code, message })).toBe(expected);
  });
});
