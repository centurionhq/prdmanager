/**
 * Deterministic design linter (SDD-144 H-12, WO-981): cheap checks over a design's files for the tropes of
 * generated design. P0 findings go back to the model, at most {@link MAX_DESIGN_CORRECTIONS} times.
 *
 * portado de apps/daemon/src/lint-artifact.ts@43b970b4769fb848cb8e551e2b03a8d587cf3cfb (Apache-2.0),
 * rewritten: colors are judged against the active design system, and the rules that assume scripts, decks
 * with theme classes or a serif display face are left out.
 *
 * The input is model output and this runs in the server process, so every scan is linear.
 */

export type DesignLintSeverity = 'P0' | 'P1';

export interface DesignLintFinding {
  severity: DesignLintSeverity;
  id: string;
  path: string;
  message: string;
  fix: string;
  snippet: string;
}

export interface DesignLintOptions {
  /** The colors the active design system defines, as {@link colorsIn} returns them. */
  allowedColors?: readonly string[];
}

export const MAX_DESIGN_CORRECTIONS = 2;

/** Without a design system, this many hand-written colors in one file means there are no tokens. */
const RAW_COLOR_LIMIT = 12;
const SNIPPET_LENGTH = 200;

const COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-z_-])|\b(?:rgba?|hsla?)\([^()]{0,80}\)/gi;

interface Color {
  /** `r,g,b`, without alpha, so a translucent shade of a color is that color. */
  rgb: string;
  opaque: boolean;
}

const channel = (value: string, scale: number) => (value.endsWith('%') ? (parseFloat(value) * scale) / 100 : parseFloat(value));

function hslToRgb(hue: number, saturation: number, lightness: number): number[] {
  const a = saturation * Math.min(lightness, 1 - lightness);
  return [0, 8, 4].map((n) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  });
}

function parseColor(literal: string): Color | null {
  if (literal.startsWith('#')) {
    const hex = literal.slice(1);
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    const rgb = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)).join(',');
    return { rgb, opaque: full.length === 6 || full.slice(6).toLowerCase() === 'ff' };
  }
  const parts = literal.slice(literal.indexOf('(') + 1, -1).split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const rgb = /^hsl/i.test(literal)
    ? hslToRgb(parseFloat(parts[0]!), parseFloat(parts[1]!) / 100, parseFloat(parts[2]!) / 100)
    : parts.slice(0, 3).map((part) => Math.round(channel(part, 255)));
  if (rgb.some((value) => Number.isNaN(value))) return null;
  return { rgb: rgb.join(','), opaque: parts[3] === undefined || channel(parts[3], 1) >= 1 };
}

const literalsIn = (text: string) => [...text.replace(/url\([^()]{0,500}\)/gi, '').matchAll(COLOR)].map((match) => match[0]);

/** Every color written in a piece of CSS, normalized. */
export function colorsIn(css: string): string[] {
  return [...new Set(literalsIn(css).flatMap((literal) => parseColor(literal)?.rgb ?? []))];
}

const rgbSet = (hexes: string) => new Set(colorsIn(hexes));

const PURPLES = rgbSet('#a855f7 #9333ea #7c3aed #6d28d9 #581c87 #8b5cf6 #a78bfa #c4b5fd #ddd6fe #ede9fe #6366f1 #4f46e5 #4338ca #3730a3 #312e81 #818cf8 #a5b4fc #c7d2fe #e0e7ff #eef2ff');
const BLUES = rgbSet('#3b82f6 #2563eb #1d4ed8 #1e40af #1e3a8a #60a5fa #93c5fd #bfdbfe #0ea5e9 #0284c7 #0369a1 #38bdf8 #7dd3fc');
const CYANS = rgbSet('#06b6d4 #0891b2 #0e7490 #155e75 #164e63 #22d3ee #67e8f9 #a5f3fc');
const DEFAULT_INDIGOS = rgbSet('#6366f1 #4f46e5 #4338ca #3730a3 #8b5cf6 #7c3aed #a855f7');
/** Translucent black and white are how shadows and scrims are written. */
const NEUTRALS = rgbSet('#000 #fff');

interface Declaration {
  property: string;
  value: string;
  /** A custom property declared for the whole document: the one place a color is written out. */
  isToken: boolean;
}

interface Rule {
  selector: string;
  declarations: Declaration[];
}

/** Removes `open … close` blocks, an unterminated one to the end, as a browser does with comments. */
function without(text: string, open: string, close: string): string {
  let kept = '';
  let from = 0;
  for (let start = text.indexOf(open); start !== -1; start = text.indexOf(open, from)) {
    kept += text.slice(from, start);
    const end = text.indexOf(close, start + open.length);
    if (end === -1) return kept;
    from = end + close.length;
  }
  return kept + text.slice(from);
}

const GLOBAL_SELECTOR = /^(?=.)(?::root|html)?(?:\[data-[\w-]{1,40}(?:=[^\]]{0,40})?\])?$/;
const isGlobal = (selector: string) => selector.length < 200 && selector.split(',').every((part) => GLOBAL_SELECTOR.test(part.trim()));

function declarationsOf(body: string, global: boolean): Declaration[] {
  return body.split(';').flatMap((raw) => {
    const colon = raw.indexOf(':');
    if (colon < 0) return [];
    const property = raw.slice(0, colon).trim().toLowerCase();
    const value = raw.slice(colon + 1).trim();
    return property && value ? [{ property, value, isToken: global && property.startsWith('--') }] : [];
  });
}

function rulesOf(css: string): Rule[] {
  const parts = without(css, '/*', '*/').split(/([{}])/);
  const rules: Rule[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i] !== '{' || parts[i + 2] !== '}') continue;
    const before = parts[i - 1]!;
    const selector = before.slice(before.lastIndexOf(';') + 1).trim();
    rules.push({ selector, declarations: declarationsOf(parts[i + 1]!, isGlobal(selector)) });
  }
  return rules;
}

function styleBlocks(html: string): string[] {
  const lower = html.toLowerCase();
  const blocks: string[] = [];
  let from = 0;
  for (let start = lower.indexOf('<style'); start !== -1; start = lower.indexOf('<style', from)) {
    const open = lower.indexOf('>', start);
    if (open === -1) break;
    const end = lower.indexOf('</style', open);
    blocks.push(html.slice(open + 1, end === -1 ? html.length : end));
    if (end === -1) break;
    from = end;
  }
  return blocks;
}

const INLINE_STYLE = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function inlineRules(html: string): Rule[] {
  return [...html.matchAll(INLINE_STYLE)].map((match) => ({ selector: '[style]', declarations: declarationsOf(match[1] ?? match[2] ?? '', false) }));
}

type Report = (severity: DesignLintSeverity, id: string, snippet: string, message: string, fix: string) => void;

const inRule = (rule: Rule, declaration: Declaration) => `${rule.selector} { ${declaration.property}: ${declaration.value} }`;
const colorsOf = (value: string) => literalsIn(value).flatMap((literal) => parseColor(literal) ?? []);

function lintGradient(rule: Rule, declaration: Declaration, allowed: ReadonlySet<string>, report: Report): void {
  const { value } = declaration;
  if (!/gradient\(/i.test(value)) return;
  const colors = colorsOf(value)
    .map((color) => color.rgb)
    .filter((rgb) => !allowed.has(rgb));
  if (colors.some((rgb) => PURPLES.has(rgb)) || /\b(?:purple|violet)\b/i.test(value)) {
    report('P0', 'purple-gradient', inRule(rule, declaration), 'A violet or purple gradient, the most common trope of generated design.', 'Use a flat surface from the design system, or its accent at a single intensity.');
    return;
  }
  const blue = colors.some((rgb) => BLUES.has(rgb)) || /\bblue\b/i.test(value);
  const cyan = colors.some((rgb) => CYANS.has(rgb)) || /\bcyan\b/i.test(value);
  if (blue && cyan) report('P0', 'trust-gradient', inRule(rule, declaration), 'A blue to cyan two-stop gradient, a stock hero background.', 'Use a flat surface or one design system color.');
}

function lintAccentCard(rule: Rule, report: Report): void {
  const stripe = rule.declarations.find((d) => d.property === 'border-left' && /^(?:[2-9]|\d{2,})px\s+solid\b/i.test(d.value));
  const rounded = rule.declarations.some((d) => d.property === 'border-radius' && !/^0(?:px)?$/.test(d.value));
  if (stripe && rounded) report('P0', 'left-accent-card', inRule(rule, stripe), 'A rounded card with a colored left border, a stock generated card.', 'Drop the left stripe or the radius; use a hairline border all round.');
}

function lintColors(rules: readonly Rule[], allowed: ReadonlySet<string>, report: Report): void {
  const handWritten: string[] = [];
  for (const rule of rules) {
    for (const declaration of rule.declarations) {
      lintGradient(rule, declaration, allowed, report);
      for (const { rgb, opaque } of colorsOf(declaration.value)) {
        if (!allowed.has(rgb) && !declaration.isToken && DEFAULT_INDIGOS.has(rgb)) {
          report('P0', 'ai-default-indigo', inRule(rule, declaration), 'The default indigo accent of generated design.', 'Use var(--accent), or another color of the design system.');
        }
        if (allowed.size > 0 && !allowed.has(rgb) && (opaque || !NEUTRALS.has(rgb))) {
          report('P0', 'color-outside-tokens', inRule(rule, declaration), 'A color the design system does not define.', 'Use a token of the design system through var(--name).');
        } else if (!declaration.isToken && opaque) {
          handWritten.push(inRule(rule, declaration));
        }
      }
    }
  }
  if (handWritten.length > (allowed.size > 0 ? 0 : RAW_COLOR_LIMIT)) {
    report('P1', 'raw-color', handWritten[0]!, `${handWritten.length} color(s) written by hand outside the token block.`, 'Declare each color once as a token in :root and use var(--name).');
  }
}

function lintUppercase(rules: readonly Rule[], report: Report): void {
  for (const rule of rules) {
    const uppercase = rule.declarations.find((d) => d.property === 'text-transform' && /^uppercase\b/i.test(d.value));
    if (!uppercase) continue;
    const spacing = rule.declarations.filter((d) => d.property === 'letter-spacing').at(-1)?.value ?? '';
    const tracked = spacing.startsWith('var(') || (/em\b/i.test(spacing) ? parseFloat(spacing) >= 0.06 : parseFloat(spacing) >= 1);
    if (!tracked) report('P1', 'all-caps-no-tracking', inRule(rule, uppercase), 'Uppercase text without letter spacing looks cramped.', 'Add letter-spacing: 0.08em to the same rule.');
  }
}

/** A tag, its attributes and the text right after it. */
const TAG = /<([a-z][a-z0-9-]*)(?![a-z0-9_-])([^<>]*)>([^<]*)/gi;
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u;
const ICON_TAGS = /^(?:h[1-6]|button|li|a)$/i;

function lintEmoji(html: string, report: Report): void {
  for (const [match, tag, attributes, text] of html.matchAll(TAG)) {
    if ((ICON_TAGS.test(tag!) || /icon/i.test(attributes!)) && EMOJI.test(text!)) {
      report('P0', 'emoji-icon', match, 'An emoji used as an interface icon.', 'Use a small inline SVG (stroke 1.6px, currentColor) or no icon.');
    }
  }
}

const FILLER = [/\blorem\s+ipsum\b/i, /\bdolor\s+sit\s+amet\b/i, /\bfeature\s+(?:one|two|three|[123])\b/i, /\b(?:placeholder|sample)\s+(?:text|content)\b/i, /\btexto\s+de\s+(?:ejemplo|relleno)\b/i, /\bcaracter[ií]stica\s+(?:uno|dos|tres|[123])\b/i];
const INVENTED_METRIC = [
  /\b(?:3|10|100)\s?[×x]\s+(?:faster|better|easier|more|m[aá]s|mejor)/i,
  /\b(?:3|10|100)\s+veces\s+(?:m[aá]s|mejor)/i,
  /\b99[.,]\d+\s?%\s+(?:de\s+)?(?:uptime|disponibilidad)/i,
  /\bzero[- ]downtime\b/i,
];

function lintCopy(html: string, report: Report): void {
  const text = without(without(html, '<style', '</style>'), '<script', '</script>').replace(/<[^<>]*>/g, ' ');
  for (const pattern of FILLER) {
    const found = pattern.exec(text);
    if (found) report('P0', 'filler-copy', found[0], 'Filler copy.', 'Write copy from the brief, or remove the section.');
  }
  for (const pattern of INVENTED_METRIC) {
    const found = pattern.exec(text);
    if (found) report('P0', 'invented-metric', found[0], 'A number with no source.', 'Remove the claim, or show a labelled gap until the person gives the real figure.');
  }
}

const PLACEHOLDER_IMAGE = /<img\b[^<>]*\ssrc\s*=\s*["']https?:\/\/(?:images\.unsplash\.com|placehold\.co|placekitten\.com|via\.placeholder\.com|picsum\.photos|loremflickr\.com)/i;

function lintFile(path: string, content: string, allowed: ReadonlySet<string>): DesignLintFinding[] {
  const findings = new Map<string, DesignLintFinding>();
  const report: Report = (severity, id, snippet, message, fix) => {
    if (findings.has(id)) return;
    const clean = snippet.replace(/\s+/g, ' ').trim();
    findings.set(id, { severity, id, path, message, fix, snippet: clean.length > SNIPPET_LENGTH ? `${clean.slice(0, SNIPPET_LENGTH - 1)}…` : clean });
  };

  const isCss = path.endsWith('.css');
  const html = isCss ? '' : without(content, '<!--', '-->');
  const rules = isCss ? rulesOf(content) : [...styleBlocks(html).flatMap(rulesOf), ...inlineRules(html)];

  lintColors(rules, allowed, report);
  rules.forEach((rule) => lintAccentCard(rule, report));
  lintEmoji(html, report);
  lintCopy(html, report);
  lintUppercase(rules, report);
  const image = PLACEHOLDER_IMAGE.exec(html);
  if (image) report('P1', 'external-image', image[0], 'A placeholder image from an external service.', 'Draw it with inline SVG or a plain block with a caption.');
  // An indigo gradient is one mistake, not two.
  if (findings.has('purple-gradient')) findings.delete('ai-default-indigo');
  return [...findings.values()];
}

/** One finding per rule and file. Only HTML, CSS and SVG files are looked at. */
export function lintDesign(files: readonly { path: string; content: string }[], options: DesignLintOptions = {}): DesignLintFinding[] {
  const allowed = new Set(options.allowedColors);
  return files.filter((file) => /\.(?:html|css|svg)$/.test(file.path)).flatMap((file) => lintFile(file.path, file.content, allowed));
}

export function renderFindingsForModel(findings: readonly DesignLintFinding[]): string {
  if (findings.length === 0) return '';
  const lines = [...findings]
    .sort((a, b) => a.severity.localeCompare(b.severity))
    .map((f) => `[${f.severity}] ${f.id} in ${f.path}: ${f.message}\n  Fix: ${f.fix}\n  Snippet: ${f.snippet}`);
  return ['<design-lint>', 'The design checker found these problems. Fix every P0 by editing the files; fix P1 where it is cheap.', ...lines, '</design-lint>'].join('\n');
}

export type DesignReview = { action: 'correct'; message: string } | { action: 'deliver'; remaining: readonly DesignLintFinding[] };

/** What a generation job does with the findings, given how many corrections it has already asked for. */
export function reviewDesign(findings: readonly DesignLintFinding[], correctionsSpent: number): DesignReview {
  const mustFix = findings.some((finding) => finding.severity === 'P0');
  if (mustFix && correctionsSpent < MAX_DESIGN_CORRECTIONS) return { action: 'correct', message: renderFindingsForModel(findings) };
  return { action: 'deliver', remaining: findings };
}
