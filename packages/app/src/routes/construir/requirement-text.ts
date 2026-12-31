/**
 * What blocks publishing, in the person's language (WO-988). The publication rules write their messages in
 * English for every surface; here each one the person can meet is recognised and said in their language, and one
 * that is not is named by its code instead of shown in English.
 */
import { documentMessages } from './document.messages.js';
interface Issue {
  readonly code: string;
  readonly message: string;
}

type Rule = readonly [RegExp, (match: RegExpExecArray) => string];

const RULES: readonly Rule[] = [
  [/ has no justification:/, () => documentMessages().noJustification],
  [/ is missing required section\(s\): (.+)$/, ([, sections]) => documentMessages().missingSections(sections!.replaceAll('## ', ''))],
  [/ needs a "justified_by" link to an approved/, () => documentMessages().needsBusinessCase],
  [/ is justified, but not by a BC/, () => documentMessages().noBusinessCase],
  [/'s business case (\S+) is not yet/, ([, id]) => documentMessages().businessCasePending(id!)],
  [/ links to missing (\S+)/, ([, id]) => documentMessages().missingLink(id!)],
  [/ must target a .*\((\S+)\)$/, ([, id]) => documentMessages().wrongTarget(id!)],
];

const BY_CODE: Readonly<Record<string, () => string>> = {
  schema: () => documentMessages().badHeader,
  invalid_content: () => documentMessages().badHeader,
  forbidden_field: () => documentMessages().forbiddenField,
};

export function requirementText({ code, message }: Issue): string {
  for (const [pattern, say] of RULES) {
    const match = pattern.exec(message);
    if (match) return say(match);
  }
  return BY_CODE[code]?.() ?? documentMessages().unknownRequirement(code);
}
