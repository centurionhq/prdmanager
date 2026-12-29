/**
 * Which controls the bar offers for each kind of element, and what each shows of it (SDD-163 §Controles por tipo
 * de elemento; canvas states 14 to 20). It says what to do; `use-element-toolbar` does it.
 */
import type { DesignBlock } from '@prdm/contracts';
import { Swatch, type ToolbarItem, type ToolbarOption } from '../../../components/ElementToolbar/ElementToolbar.js';
import { isAll, type ColorToken, type Range, type SourceElement } from './element-source.js';
import { ICONS } from './icons.js';
import { ImagePanel, LinkPanel, TextPanel, type Destination } from './panels.js';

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

export const BLOCK_NAMES: Readonly<Record<string, string>> = { p: 'Párrafo', h1: 'Título 1', h2: 'Título 2', h3: 'Título 3', h4: 'Título 4', li: 'Ítem', ul: 'Lista', ol: 'Lista numerada' };
const SHORT_NAMES: Readonly<Record<string, string>> = { p: 'P', h1: 'T1', h2: 'T2', h3: 'T3', h4: 'T4' };
export const KIND_NAMES = { text: 'Texto', button: 'Botón', image: 'Imagen', container: 'Contenedor', other: 'Elemento' } as const;

const SIZES = [12, 14, 16, 18, 20, 24, 28, 36, 48];
const SPACES = [0, 4, 8, 16, 24, 32];
const RADII = [0, 2, 4, 8, 16, 999];
/** Where a design declares no colors of its own, and after them: named, so no hex lives in the app. */
export const BASE_COLORS = [
  ['Negro', 'black'],
  ['Gris', 'gray'],
  ['Blanco', 'white'],
  ['Azul', 'navy'],
  ['Verde', 'green'],
  ['Rojo', 'crimson'],
] as const;

const px = (value: string | undefined): number | null => (value === undefined || value === '' ? null : Math.round(Number.parseFloat(value)));

function colors(tokens: readonly ColorToken[], group: string | undefined, onSelect: (value: string | null) => void): ToolbarOption[] {
  const option = (id: string, label: string, value: string, swatch: string, heading: string): ToolbarOption => ({
    id: `${group ?? ''}${id}`,
    label,
    group: group === undefined ? heading : `${group} · ${heading}`,
    swatch,
    onSelect: () => onSelect(value),
  });
  return [
    ...tokens.map((token) => option(token.name, token.name, `var(${token.name})`, token.value, 'Del diseño')),
    ...BASE_COLORS.map(([label, value]) => option(value, label, value, value, 'Básicos')),
    { id: `${group ?? ''}none`, label: 'Sin color propio', group: group === undefined ? 'Básicos' : `${group} · Básicos`, onSelect: () => onSelect(null) },
  ];
}

const chosen = (id: string, label: string, checked: boolean, onSelect: () => void, group?: string): ToolbarOption => ({ id, label, checked, onSelect, group });

export function toolbarItems({ element, styles, range, tokens, destinations, compact, actions, adjusting = false }: ItemsInput): ToolbarItem[] {
  const { kind, tag, runs } = element;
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

  const color: ToolbarItem = { id: 'color', label: 'Color del texto', icon: swatch(styles.color), menu: colors(tokens, undefined, actions.color) };
  const background: ToolbarItem = { id: 'background', label: 'Fondo', icon: swatch(styles['background-color']), menu: colors(tokens, undefined, (value) => actions.style({ 'background-color': value ?? '' })) };
  const align: ToolbarItem = {
    id: 'align',
    label: 'Alineación',
    icon: ICONS.align,
    menu: (
      [
        ['left', 'Izquierda'],
        ['center', 'Centro'],
        ['right', 'Derecha'],
        ['justify', 'Justificado'],
      ] as const
    ).map(([value, label]) => chosen(value, label, styles['text-align'] === value, () => actions.style({ 'text-align': value }))),
  };
  const link: ToolbarItem = {
    id: 'link',
    label: 'Enlace',
    icon: ICONS.link,
    panel: (close) => <LinkPanel destinations={destinations} current={element.href} close={close} onApply={actions.link} onRemove={() => actions.link(null)} />,
  };
  const lock: ToolbarItem = { id: 'lock', label: 'Bloquear elemento', icon: ICONS.lock, pressed: false, onPress: actions.lock };
  const tail: ToolbarItem[] = [
    { id: 'comment', label: 'Comentar', icon: ICONS.comment, divided: true, more: true, panel: (close) => <TextPanel name="Comentar" label="Comentario" action="Comentar" value="" multiline required close={close} onApply={actions.comment} /> },
    { id: 'adjust', label: 'Ajustes: abrir el inspector', icon: ICONS.adjust, pressed: adjusting, onPress: actions.adjust },
    { id: 'ask', label: 'Pedir en el chat', icon: ICONS.ask, onPress: actions.ask },
  ];
  const sizeItem = (label: string, menu: ToolbarOption[], text: string): ToolbarItem => ({ id: 'style', label, text, menu });

  if (kind === 'text') {
    const block = element.listId !== null && tag === 'li' ? 'li' : tag;
    const turns = /^(p|h[1-6]|ul|ol)$/.test(tag);
    const name = (compact ? SHORT_NAMES[block] : BLOCK_NAMES[block]) ?? (compact ? '' : 'Texto');
    const blocks = (['p', 'h1', 'h2', 'h3', 'h4'] as const).map((value) => chosen(value, BLOCK_NAMES[value]!, tag === value, () => actions.block(value), 'Estilo'));
    const listed = turns || element.listId !== null;
    return [
      sizeItem('Estilo y tamaño del texto', [...(turns ? blocks : []), ...sizes('Tamaño')], [name, size].filter(Boolean).join(compact ? ' ' : name && size !== null ? ' · ' : '')),
      mark('bold', 'Negrita', <b>B</b>),
      { ...mark('italic', 'Cursiva', <i>I</i>), more: true },
      { ...mark('underline', 'Subrayado', <u>U</u>), more: true },
      color,
      ...(listed
        ? [
            {
              id: 'list',
              label: 'Lista',
              icon: ICONS.list,
              divided: true,
              more: true,
              menu: [chosen('ul', 'Viñetas', tag === 'ul', () => actions.block('ul')), chosen('ol', 'Numerada', tag === 'ol', () => actions.block('ol')), chosen('p', 'Sin lista', !element.listId, () => actions.block('p'))],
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
      sizeItem('Tamaño', sizes(), size === null ? 'Tamaño' : `${size}`),
      { ...mark('bold', 'Negrita', <b>B</b>), more: true },
      {
        id: 'background',
        label: 'Color de fondo',
        icon: swatch(styles['background-color']),
        menu: [...colors(tokens, 'Fondo', (value) => actions.style({ 'background-color': value ?? '' })), ...colors(tokens, 'Texto', (value) => actions.style({ color: value ?? '' }))],
      },
      { ...align, divided: true, more: true },
      tag === 'a' ? link : { ...link, panel: undefined, unavailable: 'Sólo un enlace puede llevar a otra pantalla.' },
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
      { id: 'replace', label: 'Reemplazar imagen', icon: ICONS.image, panel: (close) => <ImagePanel close={close} onApply={actions.image} /> },
      { id: 'alt', label: 'Texto alternativo', icon: ICONS.alt, panel: (close) => <TextPanel name="Texto alternativo" label="Qué muestra la imagen" action="Guardar" value={element.alt} close={close} onApply={actions.alt} /> },
      { id: 'fit', label: 'Ajuste de la imagen', text: 'Ajuste', more: true, menu: [chosen('cover', 'Llenar', false, () => actions.style({ 'object-fit': 'cover' })), chosen('contain', 'Entera', false, () => actions.style({ 'object-fit': 'contain' }))] },
      { id: 'radius', label: 'Radio de las esquinas', text: 'Radio', more: true, menu: RADII.map((value) => chosen(`${value}`, value === 999 ? 'Redondo' : `${value}`, px(styles['border-radius']) === value, () => actions.style({ 'border-radius': `${value}px` }))) },
      { id: 'align', label: 'Alineación', icon: ICONS.align, divided: true, menu: [['left', 'Izquierda'], ['center', 'Centro'], ['right', 'Derecha']].map(([value, label]) => chosen(value!, label!, false, () => actions.style(margins[value!]!))) },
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
      { id: 'padding', label: 'Espaciado interior', text: 'Margen', menu: spaces('padding') },
      flex('row', 'En fila'),
      { ...flex('column', 'En columna'), more: compact },
      { id: 'gap', label: 'Separación', text: 'Separar', more: true, menu: spaces('gap') },
      {
        id: 'align',
        label: 'Alineación',
        icon: ICONS.align,
        divided: true,
        more: true,
        menu: (
          [
            ['flex-start', 'Al principio'],
            ['center', 'Al centro'],
            ['flex-end', 'Al final'],
            ['stretch', 'Estirado'],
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
  return [
    { id: 'unlock', label: 'Desbloquear elemento', icon: ICONS.lock, labelled: true, pressed: true, onPress: onUnlock },
    { id: 'comment', label: 'Comentar', icon: ICONS.comment, panel: (close) => <TextPanel name="Comentar" label="Comentario" action="Comentar" value="" multiline required close={close} onApply={onComment} /> },
  ];
}
