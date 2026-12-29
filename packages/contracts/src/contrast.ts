/**
 * WCAG contrast between solid colors (SDD-153, WO-1003), shared by the server's critique of a design and the
 * app's editor of a design system. A value that is not a solid color is reported, never guessed.
 */
export type Rgb = [number, number, number];
/** Red, green and blue from 0 to 255; alpha from 0 to 1. */
export type Rgba = [number, number, number, number];

export type ContrastResult = { kind: 'ratio'; ratio: number } | { kind: 'unreadable'; values: string[] };

const NAMED = new Map<string, Rgba>(
  Object.entries({
    black: [0, 0, 0], white: [255, 255, 255], gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192], red: [255, 0, 0],
    green: [0, 128, 0], blue: [0, 0, 255], yellow: [255, 255, 0], orange: [255, 165, 0], navy: [0, 0, 128], purple: [128, 0, 128], teal: [0, 128, 128], maroon: [128, 0, 0],
  }).map(([name, [r, g, b]]) => [name, [r!, g!, b!, 1]]),
);
const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const RGB = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:\s*[,/]\s*(\d*\.?\d+%?))?\s*\)$/;

function fromHex(digits: string): Rgba {
  const full = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join('') : digits;
  const [r, g, b, a = 255] = full.match(/../g)!.map((pair) => Number.parseInt(pair, 16));
  return [r!, g!, b!, a / 255];
}

export function parseCssColor(value: string): Rgba | null {
  const text = value.trim().toLowerCase();
  if (text === 'transparent') return [0, 0, 0, 0];
  const named = NAMED.get(text);
  if (named) return named;
  const hex = HEX.exec(text);
  if (hex) return fromHex(hex[1]!);
  const rgb = RGB.exec(text);
  if (!rgb) return null;
  const channels = rgb.slice(1, 4).map(Number);
  const written = rgb[4];
  const alpha = written === undefined ? 1 : written.endsWith('%') ? Number(written.slice(0, -1)) / 100 : Number(written);
  if (channels.some((channel) => channel > 255) || alpha > 1) return null;
  return [channels[0]!, channels[1]!, channels[2]!, alpha];
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const luminance = (rgb: Rgb) => {
    const [r, g, bl] = rgb.map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const over = ([r, g, b, a]: Rgba, back: Rgb): Rgb => [r, g, b].map((channel, i) => Math.round(channel * a + back[i]! * (1 - a))) as Rgb;

/** A see-through background is taken to sit on white, the page's own. */
export function contrastOfColors(foreground: string, background: string): ContrastResult {
  const front = parseCssColor(foreground);
  const behind = parseCssColor(background);
  if (!front || !behind) return { kind: 'unreadable', values: [...(front ? [] : [foreground]), ...(behind ? [] : [background])] };
  const back = over(behind, [255, 255, 255]);
  return { kind: 'ratio', ratio: contrastRatio(over(front, back), back) };
}

const toHex = (rgb: Rgb): string => `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`.toUpperCase();

/** The shade of a color closest to it that reaches the ratio on the background, darker or lighter. */
export function readableColor(foreground: string, background: string, required = 4.5): string | null {
  const front = parseCssColor(foreground);
  const behind = parseCssColor(background);
  if (!front || !behind) return null;
  const back = over(behind, [255, 255, 255]);
  const color = over(front, back);
  const towards = contrastRatio(back, [0, 0, 0]) >= contrastRatio(back, [255, 255, 255]) ? 0 : 255;
  for (let step = 0; step <= 100; step += 1) {
    const shade = color.map((channel) => Math.round(channel + ((towards - channel) * step) / 100)) as Rgb;
    if (contrastRatio(shade, back) >= required) return toHex(shade);
  }
  return null;
}
