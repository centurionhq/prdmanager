/**
 * What blocks publishing, in the person's language (WO-988). The publication rules write their messages in
 * English for every surface; here each one the person can meet is recognised and said in Spanish, and one
 * that is not is named by its code instead of shown in English.
 */
interface Issue {
  readonly code: string;
  readonly message: string;
}

type Rule = readonly [RegExp, (match: RegExpExecArray) => string];

const RULES: readonly Rule[] = [
  [/ has no justification:/, () => 'Falta la justificación: un feedback o un artefacto que respalde este documento.'],
  [/ is missing required section\(s\): (.+)$/, ([, sections]) => `Faltan secciones: ${sections!.replaceAll('## ', '')}.`],
  [/ needs a "justified_by" link to an approved/, () => 'Falta vincular un caso de negocio aprobado.'],
  [/ is justified, but not by a BC/, () => 'La justificación no incluye un caso de negocio.'],
  [/'s business case (\S+) is not yet/, ([, id]) => `El caso de negocio ${id} todavía no está aprobado.`],
  [/ links to missing (\S+)/, ([, id]) => `Vincula a ${id}, que no existe o todavía no está publicado.`],
  [/ must target a .*\((\S+)\)$/, ([, id]) => `El vínculo con ${id} apunta a un tipo de documento que no corresponde.`],
];

const BY_CODE: Readonly<Record<string, string>> = {
  schema: 'El encabezado del documento tiene un valor no válido. Revisalo en el editor completo.',
  invalid_content: 'El encabezado del documento tiene un valor no válido. Revisalo en el editor completo.',
  forbidden_field: 'El encabezado tiene un campo que no se puede escribir a mano. Quitalo en el editor completo.',
};

export function requirementText({ code, message }: Issue): string {
  for (const [pattern, say] of RULES) {
    const match = pattern.exec(message);
    if (match) return say(match);
  }
  return BY_CODE[code] ?? `Hay un requisito sin cumplir (${code}). Revisalo en el editor completo.`;
}
