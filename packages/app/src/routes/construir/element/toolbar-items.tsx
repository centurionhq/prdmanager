/**
 * Which controls the bar offers for each kind of element, and what each shows of it (SDD-163 §Controles por tipo
 * de elemento; canvas states 14 to 20). It says what to do; `use-element-toolbar` does it.
 */
import type { DesignBlock } from '@prdm/contracts';
import { Swatch, type ToolbarItem, type ToolbarOption } from '../../../components/ElementToolbar/ElementToolbar.js';
import { isAll, type ColorToken, type Range, type SourceElement } from './element-source.js';
import { ICONS } from './icons.js';
import { ImagePanel, LinkPanel, TextPanel, type Destination } from './panels.js';
import { elementMessages } from './element.messages.js';

export type Mark = 'bold' | 'italic' | 'underline';
export type Styles = Readonly<Partial<Record<string, string>>>;

export interface ElementActions {
  readonly style: (styles: Record<string, string>) => void;
  readonly mark: (mark: Mark) => void;
  readonly color: (value: string | null) => void;
  readonly block: (block: DesignBlock) => void;
  readonly link: (href: string | null) => void;
  readonly image: (src: string) => void;
  readonly alt: (alt: string) => void;
  readonly lock: () => void;
  readonly comment: (body: string) => void;
  readonly ask: () => void;
  /** Opens or closes the inspector. */
  readonly adjust: () => void;
}

export interface ItemsInput {
  readonly element: SourceElement;
  /** What the frame says the element looks like now. */
  readonly styles: Styles;
  readonly range: Range | null;
  readonly tokens: readonly ColorToken[];
  readonly destinations: readonly Destination[];
  readonly compact: boolean;
  readonly actions: ElementActions;
  /** The inspector is open. */
  readonly adjusting?: boolean;
}

export const blockName = (tag: string): string | undefined => elementMessages().blocks[tag];
const shortName = (tag: string): string | undefined => elementMessages().shortBlocks[tag];
export const kindName = (kind: SourceElement['kind']): string => elementMessages().kinds[kind];

const SIZES = [12, 14, 16, 18, 20, 24, 28, 36, 48];
const SPACES = [0, 4, 8, 16, 24, 32];
const RADII = [0, 2, 4, 8, 16, 999];
/** Where a design declares no colors of its own, and after them: named, so no hex lives in the app. */
export const baseColors = (): readonly (readonly [string, string])[] => {
  const names = elementMessages().colors;
  return (['black', 'gray', 'white', 'navy', 'green', 'crimson'] as const).map((value) => [names[value], value] as const);
};

const px = (value: string | undefined): number | null => (value === undefined || value === '' ? null : Math.round(Number.parseFloat(value)));

/** `key` keeps the ids of two groups of colors apart; `name` is what their headings say. */
function colors(tokens: readonly ColorToken[], section: { readonly key: string; readonly name: string } | undefined, onSelect: (value: string | null) => void): ToolbarOption[] {
  const t = elementMessages();
  const headed = (heading: string): string => (section === undefined ? heading : `${section.name} · ${heading}`);
  const option = (id: string, label: string, value: string, swatch: string, heading: string): ToolbarOption => ({
    id: `${section?.key ?? ''}${id}`,
    label,
    group: headed(heading),
    swatch,
    onSelect: () => onSelect(value),
  });
  return [
    ...tokens.map((token) => option(token.name, token.name, `var(${token.name})`, token.value, t.fromDesign)),
    ...baseColors().map(([label, value]) => option(value, label, value, value, t.basic)),
    { id: `${section?.key ?? ''}none`, label: t.noOwnColor, group: headed(t.basic), onSelect: () => onSelect(null) },
  ];
}

const chosen = (id: string, label: string, checked: boolean, onSelect: () => void, group?: string): ToolbarOption => ({ id, label, checked, onSelect, group });

export function toolbarItems({ element, styles, range, tokens, destinations, compact, actions, adjusting = false }: ItemsInput): ToolbarItem[] {
  const { kind, tag, runs } = element;
  const t = elementMessages();
  const size = px(styles['font-size']);
  const stretch = range && runs ? range : null;
  const marked = (mark: Mark): boolean => {
    if (stretch) return isAll(runs!, stretch, mark);
    if (mark === 'bold') return Number(styles['font-weight'] ?? 0) >= 600;
    if (mark === 'italic') return styles['font-style'] === 'italic';
    return (styles['text-decoration'] ?? '').includes('underline');
  };
  const sizes = (group?: string): ToolbarOption[] => SIZES.map((value) => chosen(`size-${value}`, `${value}`, size === value, () => actions.style({ 'font-size': `${value}px` }), group));
  const mark = (id: Mark, label: string, text: ToolbarItem['text']): ToolbarItem => ({ id, label, text, pressed: marked(id), onPress: () => actions.mark(id) });
  const swatch = (value: string | undefined) => <Swatch color={value && value !== '' ? value : 'transparent'} />;

  const color: ToolbarItem = { id: 'color', label: t.textColor, icon: swatch(styles.color), menu: colors(tokens, undefined, actions.color) };
  const background: ToolbarItem = { id: 'background', label: t.background, icon: swatch(styles['background-color']), menu: colors(tokens, undefined, (value) => actions.style({ 'background-color': value ?? '' })) };
  const align: ToolbarItem = {
    id: 'align',
    label: t.align,
    icon: ICONS.align,
    menu: (
      [
        ['left', t.left],
        ['center', t.center],
        ['right', t.right],
        ['justify', t.justify],
      ] as const
    ).map(([value, label]) => chosen(value, label, styles['text-align'] === value, () => actions.style({ 'text-align': value }))),
  };
  const link: ToolbarItem = {
    id: 'link',
    label: t.link,
    icon: ICONS.link,
    panel: (close) => <LinkPanel destinations={destinations} current={element.href} close={close} onApply={actions.link} onRemove={() => actions.link(null)} />,
  };
  const lock: ToolbarItem = { id: 'lock', label: t.lockElement, icon: ICONS.lock, pressed: false, onPress: actions.lock };
  const tail: ToolbarItem[] = [
    { id: 'comment', label: t.comment, icon: ICONS.comment, divided: true, more: true, panel: (close) => <TextPanel name={t.comment} label={t.commentField} action={t.comment} value="" multiline required close={close} onApply={actions.comment} /> },
    { id: 'adjust', label: t.adjust, icon: ICONS.adjust, pressed: adjusting, onPress: actions.adjust },
    { id: 'ask', label: t.askInChat, icon: ICONS.ask, onPress: actions.ask },
  ];
  const sizeItem = (label: string, menu: ToolbarOption[], text: string): ToolbarItem => ({ id: 'style', label, text, menu });

  if (kind === 'text') {
    const block = element.listId !== null && tag === 'li' ? 'li' : tag;
    const turns = /^(p|h[1-6]|ul|ol)$/.test(tag);
    const name = (compact ? shortName(block) : blockName(block)) ?? (compact ? '' : t.text);
    const blocks = (['p', 'h1', 'h2', 'h3', 'h4'] as const).map((value) => chosen(value, blockName(value)!, tag === value, () => actions.block(value), t.style));
    const listed = turns || element.listId !== null;
    return [
      sizeItem(t.styleAndSize, [...(turns ? blocks : []), ...sizes(t.size)], [name, size].filter(Boolean).join(compact ? ' ' : name && size !== null ? ' · ' : '')),
      mark('bold', t.bold, <b>B</b>),
      { ...mark('italic', t.italic, <i>I</i>), more: true },
      { ...mark('underline', t.underline, <u>U</u>), more: true },
      color,
      ...(listed
        ? [
            {
              id: 'list',
              label: t.list,
              icon: ICONS.list,
              divided: true,
              more: true,
              menu: [chosen('ul', t.bulleted, tag === 'ul', () => actions.block('ul')), chosen('ol', t.numbered, tag === 'ol', () => actions.block('ol')), chosen('p', t.noList, !element.listId, () => actions.block('p'))],
            },
          ]
        : []),
      { ...align, more: true },
      link,
      lock,
      ...tail.map((item) => (item.id === 'ask' ? { ...item, more: true } : item)),
    ];
  }
  if (kind === 'button') {
    return [
      sizeItem(t.size, sizes(), size === null ? t.size : `${size}`),
      { ...mark('bold', t.bold, <b>B</b>), more: true },
      {
        id: 'background',
        label: t.backgroundColor,
        icon: swatch(styles['background-color']),
        menu: [...colors(tokens, { key: 'Fondo', name: t.background }, (value) => actions.style({ 'background-color': value ?? '' })), ...colors(tokens, { key: 'Texto', name: t.text }, (value) => actions.style({ color: value ?? '' }))],
      },
      { ...align, divided: true, more: true },
      tag === 'a' ? link : { ...link, panel: undefined, unavailable: t.onlyLinks },
      lock,
      ...tail,
    ];
  }
  if (kind === 'image') {
    const margins: Record<string, Record<string, string>> = {
      left: { display: 'block', 'margin-left': '0', 'margin-right': 'auto' },
      center: { display: 'block', 'margin-left': 'auto', 'margin-right': 'auto' },
      right: { display: 'block', 'margin-left': 'auto', 'margin-right': '0' },
    };
    return [
      { id: 'replace', label: t.replaceImage, icon: ICONS.image, panel: (close) => <ImagePanel close={close} onApply={actions.image} /> },
      { id: 'alt', label: t.altText, icon: ICONS.alt, panel: (close) => <TextPanel name={t.altText} label={t.imageShows} action={t.save} value={element.alt} close={close} onApply={actions.alt} /> },
      { id: 'fit', label: t.imageFit, text: t.fit, more: true, menu: [chosen('cover', t.fill, false, () => actions.style({ 'object-fit': 'cover' })), chosen('contain', t.contain, false, () => actions.style({ 'object-fit': 'contain' }))] },
      { id: 'radius', label: t.cornerRadius, text: t.radius, more: true, menu: RADII.map((value) => chosen(`${value}`, value === 999 ? t.round : `${value}`, px(styles['border-radius']) === value, () => actions.style({ 'border-radius': `${value}px` }))) },
      { id: 'align', label: t.align, icon: ICONS.align, divided: true, menu: [['left', t.left], ['center', t.center], ['right', t.right]].map(([value, label]) => chosen(value!, label!, false, () => actions.style(margins[value!]!))) },
      lock,
      ...tail,
    ];
  }
  if (kind === 'container') {
    const direction = styles.display === 'flex' ? (styles['flex-direction'] ?? 'row') : null;
    const spaces = (property: string): ToolbarOption[] => SPACES.map((value) => chosen(`${value}`, `${value}`, px(styles[property]) === value, () => actions.style({ [property]: `${value}px` })));
    const flex = (id: 'row' | 'column', label: string): ToolbarItem => ({ id, label, icon: ICONS[id], pressed: direction === id, onPress: () => actions.style({ display: 'flex', 'flex-direction': id }) });
    return [
      background,
      { id: 'padding', label: t.padding, text: t.margin, menu: spaces('padding') },
      flex('row', t.inRow),
      { ...flex('column', t.inColumn), more: compact },
      { id: 'gap', label: t.gap, text: t.separate, more: true, menu: spaces('gap') },
      {
        id: 'align',
        label: t.align,
        icon: ICONS.align,
        divided: true,
        more: true,
        menu: (
          [
            ['flex-start', t.atStart],
            ['center', t.atCenter],
            ['flex-end', t.atEnd],
            ['stretch', t.stretched],
          ] as const
        ).map(([value, label]) => chosen(value, label, styles['align-items'] === value, () => actions.style({ 'align-items': value }))),
      },
      lock,
      ...tail,
    ];
  }
  return [lock, ...tail];
}

/** A locked element: it can only be unlocked and talked about. */
export function lockedItems(onUnlock: () => void, onComment: (body: string) => void): ToolbarItem[] {
  const t = elementMessages();
  return [
    { id: 'unlock', label: t.unlockElement, icon: ICONS.lock, text: <span>{t.unlock}</span>, pressed: true, onPress: onUnlock },
    { id: 'comment', label: t.comment, icon: ICONS.comment, panel: (close) => <TextPanel name={t.comment} label={t.commentField} action={t.comment} value="" multiline required close={close} onApply={onComment} /> },
  ];
}
