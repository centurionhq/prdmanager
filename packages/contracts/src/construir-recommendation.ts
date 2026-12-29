/**
 * What a model sends for a question's recommendation, repaired without ever inventing one (ADR-015). Seen
 * in production: no `recommendedOptionId`, and an option's description starting with «Recomendado: …».
 * It runs inside the card schema, so the server and the app that rebuilds a saved card read it the same.
 */

const MARK = '(?:recomendad[oa]|recommended)';
/** «Recomendado: …», «(Recomendada) …» at the start, or «(recomendado)» at the end; never «No recomendado». */
const MARKED = new RegExp(`^\\s*[([]?\\s*${MARK}\\s*(?:[)\\]:.,;!—–-]|$)|[([]\\s*${MARK}\\s*[)\\]]\\s*\\.?\\s*$`, 'i');

interface RawOption {
  id?: unknown;
  label?: unknown;
  description?: unknown;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null && !Array.isArray(value);
const isMarked = ({ label, description }: RawOption): boolean => [label, description].some((text) => typeof text === 'string' && MARKED.test(text));

/** The option the model meant: by id, by its label, or the only one marked. */
function meant(options: readonly RawOption[], named: unknown): unknown {
  const byName = options.find((option) => option.id === named) ?? options.find((option) => option.label === named);
  if (byName) return byName.id;
  const marked = options.filter(isMarked);
  return marked.length === 1 ? marked[0]!.id : undefined;
}

function withoutBlankDescription(option: unknown): unknown {
  if (!isObject(option)) return option;
  const { description, ...rest } = option as RawOption;
  return description === null || (typeof description === 'string' && description.trim() === '') ? rest : option;
}

export function repairRecommendation(question: unknown): unknown {
  if (!isObject(question)) return question;
  const { recommendedOptionId, ...rest } = question as { recommendedOptionId?: unknown; options?: unknown };
  // An option described with nothing has no description.
  if (Array.isArray(rest.options)) rest.options = rest.options.map(withoutBlankDescription);
  const options = Array.isArray(rest.options) ? rest.options.filter(isObject) : [];
  const id = meant(options, recommendedOptionId);
  return id === undefined ? rest : { ...rest, recommendedOptionId: id };
}
