/**
 * The floating bar over the picked element (SDD-163 B-10/B-11). A change is shown in the frame at once, saved
 * against the version of the screen it was read at, and taken back if the server refuses it. What the frame says
 * is only used to draw: what gets written is built from the screen's source.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { DESIGN_BRIDGE_RECTS_MAX, DESIGN_PREVIEW_STYLE_PROPERTIES, type DesignBlock, type DesignFile, type DesignPatchOperation, type DesignProject, type DesignTextRun } from '@prdm/contracts';
import { ApiClientError } from '../../../api/api-client-error.js';
import { commentOnElement, editDesign, listDesignLocks, lockDesignElement, unlockDesignElement } from '../../../api/design-edit.js';
import { getDesign, getDesignFile } from '../../../api/design.js';
import { errorMessage } from '../../../api/error-message.js';
import type { ElementLayer, LayerView } from '../../../components/DesignBoard/DesignBoard.js';
import type { BridgeSend } from '../../../components/DesignPreview/DesignFrame.js';
import type { BridgeMessage } from '../../../components/DesignPreview/preview-protocol.js';
import { CompareBar, type Look } from '../../../components/CompareBar/CompareBar.js';
import { elementName } from '../design-work.js';
import { ElementToolbar } from '../../../components/ElementToolbar/ElementToolbar.js';
import { MoveHandle, moveLabel } from '../../../components/MoveHandle/MoveHandle.js';
import { ResizeHandles, type Size } from '../../../components/ResizeHandles/ResizeHandles.js';
import { useLoad } from '../use-load.js';
import styles from './ElementLayer.module.css';
import { anchorsOf, colorTokens, formatRuns, isAll, readElement, relativeTo, siblingsOf, spliceRuns, type Format, type Range, type SourceElement } from './element-source.js';
import { ICONS } from './icons.js';
import { lengthTokens } from './design-values.js';
import { ElementInspector, textOf, type InspectorActions } from './ElementInspector.js';
import { BLOCK_NAMES, KIND_NAMES, lockedItems, toolbarItems, type ElementActions, type Mark, type Styles } from './toolbar-items.js';

/** A person reordered an element (WO-951): what the chat says of it, and takes back. */
export interface HandMove {
  readonly designId: string;
  readonly path: string;
  readonly revision: number;
  readonly text: string;
}

/** What the agent is doing, or did, to the picked element. */
export interface ElementMark {
  readonly tone: 'working' | 'done' | 'unchanged';
  readonly text: string;
  /** The revision the change left, once it is done. */
  readonly revision?: number | null;
}

export interface ElementToolbarInput {
  readonly orgSlug: string;
  readonly projectSlug: string;
  /** `null` while no element of the current version is picked. */
  readonly target: { readonly design: DesignProject; readonly path: string; readonly elementId: string } | null;
  readonly compact: boolean;
  /** A screen was written, or turned out to have moved on. */
  readonly onChanged: () => void;
  readonly onWritten: (designId: string, revision: number) => void;
  /** The element to keep picked, after the one that was became another. */
  readonly onReselect: (elementId: string) => void;
  readonly onAsk: () => void;
  /** The picked element is no longer in its screen. */
  readonly onGone?: () => void;
  readonly mark?: ElementMark;
  /** Whether the inspector is open, and how it is opened and closed. */
  readonly inspecting?: boolean;
  readonly onInspect?: (open: boolean) => void;
  /** A person's own change to an element was saved; `what` names it, as in «el botón». */
  readonly onHand?: (what: string, revision: number) => void;
  /** A move was saved: said apart from the other changes by hand, with its own way back. */
  readonly onMoved?: (move: HandMove) => void;
  /** Takes back the last change of the picked element's design. */
  readonly onUndo?: () => void;
  /** A comment on the picked element was saved. */
  readonly onCommented?: () => void;
  /** Grows when a lock is taken off elsewhere, so that they are read again. */
  readonly unlocks?: number;
}

export interface ElementToolbarState {
  /** The properties of the picked element, while the inspector is open over one. */
  readonly inspector: { readonly title: string; readonly body: ReactElement } | null;
  /** What is picked is the screen itself: its adjustments are those of the whole design. */
  readonly wholeScreen: boolean;
  readonly layer: ElementLayer | undefined;
  readonly saving: boolean;
  /** A refused save of what is no longer picked, which the bar cannot say over it. */
  readonly lost: string | null;
  /** Alt+F10 and Ctrl or Cmd with B, I, U, heard in the app. */
  readonly keyDown: (event: KeyboardEvent) => void;
}

/** The element a write is about, and the version of its screen it was read at. */
interface Written {
  readonly design: DesignProject;
  readonly path: string;
  readonly elementId: string;
  readonly version: number;
  readonly runs: readonly DesignTextRun[];
}

interface Notice {
  readonly key: string;
  readonly text: string;
  readonly problem: boolean;
}

const LOCKED = 'Hay un elemento bloqueado que ese cambio tocaría: no se guardó nada. Desbloquealo para cambiarlo.';
const MOVED_ON = 'La pantalla cambió mientras tanto y tu cambio no se guardó. Ya la volvimos a leer.';
const WHOLE = 'Este texto tiene otra estructura: el formato se aplica a todo el elemento.';
const SHORTCUTS: Readonly<Record<string, Mark>> = { b: 'bold', i: 'italic', u: 'underline' };
const PREVIEWED = new Set<string>(DESIGN_PREVIEW_STYLE_PROPERTIES);
/** The changes a sample of the element can show. */
const COMPARED = new Set<DesignPatchOperation['kind']>(['set-style', 'set-text', 'set-rich-text']);

function reason(error: unknown): string {
  if (!(error instanceof ApiClientError) || error.status !== 409) return errorMessage(error);
  return error.code === 'element_locked' ? LOCKED : MOVED_ON;
}

export function useElementToolbar({ orgSlug, projectSlug, target, compact, onChanged, onWritten, onReselect, onAsk, onGone, mark, inspecting = false, onInspect, onHand, onMoved, onUndo, onCommented, unlocks = 0 }: ElementToolbarInput): ElementToolbarState {
  const link = useRef<BridgeSend | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState(0);
  const [lockTick, setLockTick] = useState(0);
  /** Counts loads of the screen's frame: what it was told is told again. */
  const [frames, setFrames] = useState(0);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [inspected, setInspected] = useState<{ elementId: string; styles: Styles } | null>(null);
  const [range, setRange] = useState<(Range & { elementId: string }) | null>(null);
  /** The element being written over on the screen (WO-950). */
  const [typing, setTyping] = useState<string | null>(null);
  /** What was being written over, kept for when it ends by picking something else. */
  const written = useRef<Written | null>(null);
  /** A text the screen did not take because it had moved on (state 10). */
  const [conflict, setConflict] = useState<{ key: string; text: string } | null>(null);

  /** How the element looked before the last change, shown against how it looks now (states 04 and 07). */
  const [compare, setCompare] = useState<{ key: string; before: Look; revision: number } | null>(null);
  /** Kept while the agent works on it. */
  const beforeAgent = useRef<{ key: string; look: Look } | null>(null);

  const design = target?.design;
  const elementKey = target ? `${target.design.id}:${target.path}:${target.elementId}` : null;
  /** What is picked now, for an answer that arrives after it was. */
  const pickedNow = useRef(elementKey);
  pickedNow.current = elementKey;
  const fileKey = target ? `${target.design.id}:${target.design.revision}:${target.path}:${tick}` : null;
  /** The screen as the server has it, the design's files and the colors it declares. */
  const read = useLoad(fileKey, async () => {
    const [file, detail] = await Promise.all([getDesignFile(orgSlug, projectSlug, target!.design.id, target!.path), getDesign(orgSlug, projectSlug, target!.design.id)]);
    const sheets = await Promise.all(detail.files.filter((other: DesignFile) => other.path.endsWith('.css')).slice(0, 6).map((other) => getDesignFile(orgSlug, projectSlug, target!.design.id, other.path)));
    return { file, screens: detail.files.map((other) => other.path).filter((path) => path.endsWith('.html')), sheets: sheets.map((sheet) => sheet.content) };
  });
  const locks = useLoad(target ? `${target.design.id}:${target.design.revision}:${lockTick}:${unlocks}` : null, () => listDesignLocks(orgSlug, projectSlug, target!.design.id));

  // What is shown is kept while it is read again, as long as it is the same screen.
  const current = target && read.data && read.dataKey?.startsWith(`${target.design.id}:`) && read.data.file.path === target.path ? read.data : null;
  const fresh = current !== null && read.dataKey === fileKey;
  const element: SourceElement | null = current ? readElement(current.file.content, target!.elementId) : null;
  const held = target && locks.data && locks.dataKey?.startsWith(`${target.design.id}:`) ? locks.data.filter((lock) => lock.path === target.path).map((lock) => lock.elementId) : [];
  const lockedBy = element?.lineage.find((id) => held.includes(id)) ?? null;
  const siblings = current && element && element.tag !== 'body' ? siblingsOf(current.file.content, target!.elementId) : null;
  const styleNow: Styles = inspected && inspected.elementId === target?.elementId ? inspected.styles : {};
  const picked = range && range.elementId === target?.elementId ? { start: range.start, end: range.end } : null;

  const look = (): Look | null => {
    if (!element || Object.keys(styleNow).length === 0) return null;
    const words = element.runs?.map((run) => run.text).join('').trim();
    return { text: words || KIND_NAMES[element.kind], styles: styleNow };
  };

  useEffect(() => {
    const seenNow = look();
    if (mark?.tone === 'working' && elementKey !== null && beforeAgent.current?.key !== elementKey && seenNow) beforeAgent.current = { key: elementKey, look: seenNow };
    const before = beforeAgent.current;
    if (mark?.tone !== 'done' || mark.revision == null || before?.key !== elementKey) return;
    beforeAgent.current = null;
    setCompare({ key: before!.key, before: before!.look, revision: mark.revision });
  });

  useEffect(() => {
    setRange(null);
    setNotice(null);
    setLost(null);
    setTyping(null);
    setConflict(null);
  }, [elementKey]);

  useEffect(() => {
    if (target) link.current?.({ type: 'inspect', elementId: target.elementId });
  }, [elementKey, frames]);

  // Only an element that was there: what the frame picked may not be written in the source at all.
  const seen = useRef<string | null>(null);
  if (element !== null) seen.current = elementKey;
  const missing = fresh && element === null && seen.current === elementKey;
  useEffect(() => {
    if (elementKey !== null) setGone(null);
    if (!missing) return;
    setGone(`El elemento que habías elegido ya no está en ${target!.path}.`);
    onGone?.();
  }, [elementKey, missing]);

  const say = (text: string, problem = false): void => setNotice(elementKey === null ? null : { key: elementKey, text, problem });

  /** Writes the screen: shown first, and taken back if it is not kept. `note` is said about what is being done. */
  function write(operations: DesignPatchOperation[], preview?: { styles?: Record<string, string>; runs?: DesignTextRun[] }, then?: () => void, note?: string, at?: Written, typed?: string): boolean {
    const place = at ?? (target && current ? { ...target, version: current.file.version } : null);
    if (!place) return false;
    // Nothing is written over a version that is being read, and it is said rather than swallowed.
    if ((!at && !fresh) || writing.current) {
      say('Todavía estamos guardando y leyendo la pantalla. Probá de nuevo en un momento.');
      return false;
    }
    writing.current = true;
    setSaving(true);
    if (note) say(note);
    else setNotice(null);
    setLost(null);
    const { design: written, path, elementId, version } = place;
    const writtenKey = `${written.id}:${path}:${elementId}`;
    const before = pickedNow.current === writtenKey ? look() : null;
    // The frame it was made on, which another screen may have replaced by the time the answer arrives.
    const send = link.current;
    const shown = preview && {
      ...(preview.runs ? { runs: preview.runs } : {}),
      ...(preview.styles ? { styles: Object.fromEntries(Object.entries(preview.styles).filter(([name]) => PREVIEWED.has(name))) } : {}),
    };
    if (shown && Object.keys(shown).some((key) => key !== 'styles' || Object.keys(shown.styles!).length > 0)) send?.({ type: 'preview', elementId, ...shown });
    editDesign(orgSlug, projectSlug, written.id, { path, expectedVersion: version, operations }).then(
      ({ revision }) => {
        onWritten(written.id, revision);
        const [first] = operations;
        if (first?.kind === 'move' && onMoved) onMoved({ designId: written.id, path, revision, text: movedText(first) });
        else if (first && onHand) onHand(nameOf(elementId), revision);
        if (before && first && COMPARED.has(first.kind)) setCompare({ key: writtenKey, before, revision });
        else setCompare(null);
        if (pickedNow.current === writtenKey) then?.();
        finish();
      },
      (error: unknown) => {
        send?.({ type: 'revert', elementId });
        send?.({ type: 'inspect', elementId });
        if (pickedNow.current === writtenKey && typed !== undefined && reason(error) === MOVED_ON) {
          setConflict({ key: writtenKey, text: typed });
          onInspect?.(true);
        } else if (pickedNow.current === writtenKey) say(reason(error), true);
        else setLost(`En ${path} de «${written.title}»: ${reason(error)}`);
        if (error instanceof ApiClientError && error.code === 'element_locked') setLockTick((n) => n + 1);
        finish();
      },
    );
    return true;
  }

  /** As the chat says it: «el título», «el botón». */
  function nameOf(elementId: string): string {
    if (element === null || target?.elementId !== elementId) return 'el elemento';
    if (/^h[1-6]$/.test(element.tag)) return 'el título';
    return elementName(KIND_NAMES[element.kind].toLowerCase()).the;
  }

  /** «Avisar», or «el botón» when it shows no words. */
  function quoted(): string {
    const words = element?.runs?.map((run) => run.text).join('').trim();
    return words ? `«${words.slice(0, 40)}»` : nameOf(target!.elementId);
  }

  function movedText({ targetId, position }: Extract<DesignPatchOperation, { kind: 'move' }>): string {
    const beside = siblings?.others.find((other) => other.id === targetId)?.name ?? 'otro elemento';
    return `Moviste ${quoted()} ${position === 'before' ? 'antes de' : 'después de'} ${beside}`.replace(' de el ', ' del ');
  }

  /** Puts the element with `at` of its siblings before it. */
  function moveTo(at: number): void {
    const { others } = siblings!;
    const anchor = at === 0 ? others[0]! : others[at - 1]!;
    write([{ kind: 'move', id: target!.elementId, targetId: anchor.id, position: at === 0 ? 'before' : 'after' }]);
  }

  function finish(): void {
    writing.current = false;
    setSaving(false);
    setTick((n) => n + 1);
    onChanged();
  }

  /** Formats the selected stretch, or the whole text for a destination. */
  function rewrite(format: Format, over: Range): void {
    const runs = formatRuns(element!.runs!, over, format);
    write([{ kind: 'set-rich-text', id: target!.elementId, runs }], { runs });
  }

  const style = (next: Record<string, string>, note?: string): boolean => {
    const accepted = write([{ kind: 'set-style', id: target!.elementId, styles: next }], { styles: next }, undefined, note);
    if (accepted) setInspected((last) => (last && last.elementId === target?.elementId ? { ...last, styles: { ...last.styles, ...next } } : last));
    return accepted;
  };

  /** What was written over the screen. The source is what gets written, so it has to say what the screen said. */
  function retype(elementId: string, before: string, text: string): void {
    // Read by now, if it was not when the writing started.
    const at = written.current?.elementId === elementId ? written.current : target?.elementId === elementId && current && element?.runs && lockedBy === null ? here() : null;
    written.current = null;
    const problem = !at ? 'este texto no se puede escribir sobre la pantalla, o todavía la estábamos leyendo' : textOf(at.runs) !== before ? 'la pantalla cambió mientras tanto' : writing.current ? 'todavía estábamos guardando' : null;
    if (problem === null) return void writeText(at!, text);
    // What was typed is said back, never dropped in silence.
    link.current?.({ type: 'revert', elementId });
    say(`No se guardó «${text}»: ${problem}. Volvé a escribirlo.`, true);
  }

  /** The element's text, keeping the format of what was not touched. */
  function writeText(at: Written, text: string, preview = false): boolean {
    const { elementId, runs } = at;
    const [only] = runs;
    const plain = runs.length <= 1 && !text.includes('\n') && (!only || Object.keys(only).length === 1);
    const next = plain ? [] : spliceRuns(runs, text);
    const operation: DesignPatchOperation = next.length > 0 ? { kind: 'set-rich-text', id: elementId, runs: next } : { kind: 'set-text', id: elementId, value: plain ? text : '' };
    const accepted = write([operation], preview && next.length > 0 ? { runs: next } : undefined, undefined, undefined, at, text);
    // The kept text is only let go of once it is on its way.
    if (accepted) setConflict(null);
    return accepted;
  }

  function typingOver(elementId: string, on: boolean): void {
    setTyping(on ? elementId : null);
    // Never what was being written somewhere else: screens that are copies share their ids.
    if (on) written.current = null;
    if (on && target?.elementId === elementId && current && element?.runs && lockedBy === null) written.current = { ...target, version: current.file.version, runs: element.runs };
  }

  /** A range can only be formatted where the whole text can be written again. */
  const stretch = (): Range | null => {
    if (!picked || !element || element.runs === null) return null;
    const length = element.runs.reduce((total, run) => total + run.text.length, 0);
    return picked.end <= length ? picked : null;
  };

  /** Said when a range was selected and the format goes to the whole element instead. */
  const whole = picked && element?.runs === null ? WHOLE : undefined;

  const actions: ElementActions = {
    style,
    mark: (mark) => {
      const over = stretch();
      if (over) return rewrite({ [mark]: !isAll(element!.runs!, over, mark) }, over);
      if (mark === 'bold') return style({ 'font-weight': Number(styleNow['font-weight'] ?? 0) >= 600 ? '400' : '700' }, whole);
      if (mark === 'italic') return style({ 'font-style': styleNow['font-style'] === 'italic' ? 'normal' : 'italic' }, whole);
      style({ 'text-decoration': (styleNow['text-decoration'] ?? '').includes('underline') ? 'none' : 'underline' }, whole);
    },
    color: (value) => {
      const over = stretch();
      if (over) return rewrite({ color: value }, over);
      style({ color: value ?? '' }, whole);
    },
    block: (block: DesignBlock) => {
      if (!element) return;
      // A list is turned back from the list itself, which is then what stays picked.
      const id = element.listId ?? target!.elementId;
      write([{ kind: 'set-block', id, block }], undefined, id === target!.elementId ? undefined : () => onReselect(id));
    },
    link: (href) => {
      if (!element) return;
      if (element.tag === 'a') return write([{ kind: 'set-link', id: target!.elementId, href: href ?? '#' }]);
      if (element.runs === null) return say('Este texto tiene otra estructura y no se le puede poner un enlace sin perderla.', true);
      const over = stretch() ?? { start: 0, end: element.runs.reduce((total, run) => total + run.text.length, 0) };
      rewrite({ href }, over);
    },
    image: (src) => write([{ kind: 'set-image', id: target!.elementId, src, alt: element?.alt ?? '' }]),
    alt: (alt) => write([{ kind: 'set-image', id: target!.elementId, src: element!.src, alt }]),
    lock: () => {
      const { design: locked, path, elementId } = target!;
      lockDesignElement(orgSlug, projectSlug, locked.id, { path, elementId }).then(
        () => {
          setLockTick((n) => n + 1);
          say('Elemento bloqueado: ni a mano ni el agente lo cambian hasta que lo desbloquees.');
        },
        (error: unknown) => say(errorMessage(error), true),
      );
    },
    comment: (body) => {
      const { design: commented, path, elementId } = target!;
      commentOnElement(orgSlug, projectSlug, commented.id, { path, elementId, body }).then(
        () => {
          say('Comentario guardado.');
          onCommented?.();
        },
        (error: unknown) => say(`No se guardó el comentario «${body}»: ${errorMessage(error)}`, true),
      );
    },
    ask: onAsk,
    adjust: () => onInspect?.(!inspecting),
  };

  const here = (): Written => ({ ...target!, version: current!.file.version, runs: element!.runs ?? [] });
  const inspectorActions: InspectorActions = {
    previewText: (text) => {
      if (!element?.runs) return;
      const runs = text === null ? [] : spliceRuns(element.runs, text);
      link.current?.(runs.length > 0 ? { type: 'preview', elementId: target!.elementId, runs } : { type: 'revert', elementId: target!.elementId });
    },
    text: (text) => writeText(here(), text, true),
    previewStyle: (styles) => {
      const elementId = target!.elementId;
      const shown = styles && Object.fromEntries(Object.entries(styles).filter(([name, value]) => PREVIEWED.has(name) && value !== ''));
      link.current?.(shown && Object.keys(shown).length > 0 ? { type: 'preview', elementId, styles: shown } : { type: 'revert', elementId });
    },
    style,
    alt: (alt) => write([{ kind: 'set-image', id: target!.elementId, src: element!.src, alt }]),
    move: (direction) => {
      const targetId = direction === 'up' ? element!.previousId! : element!.nextId!;
      write([{ kind: 'move', id: target!.elementId, targetId, position: direction === 'up' ? 'before' : 'after' }]);
    },
    remove: () => {
      // Gone because it was asked for: nothing to say about it.
      seen.current = null;
      write([{ kind: 'remove', id: target!.elementId }], undefined, () => {
        seen.current = null;
        onGone?.();
      });
    },
  };

  function unlock(): void {
    const { design: unlocked, path } = target!;
    unlockDesignElement(orgSlug, projectSlug, unlocked.id, { path, elementId: lockedBy! }).then(
      () => {
        setLockTick((n) => n + 1);
        say('Elemento desbloqueado.');
      },
      (error: unknown) => say(errorMessage(error), true),
    );
  }

  const destinations =
    current && target
      ? [
          ...current.screens.filter((path) => path !== target.path).map((path) => ({ value: relativeTo(target.path, path), label: path })),
          ...anchorsOf(current.file.content).map((id) => ({ value: `#${id}`, label: `Sección #${id}` })),
        ]
      : [];

  function focusBar(): void {
    bar.current?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus();
  }

  function receive(message: BridgeMessage): void {
    if (message.type === 'ready') {
      setRange(null);
      setTyping(null);
      setFrames((n) => n + 1);
      return;
    }
    if (message.type === 'editing') return typingOver(message.elementId, message.on);
    if (message.type === 'edited') return retype(message.elementId, message.before, message.text);
    // Anything about another element than the picked one is left out.
    if (!target || !('elementId' in message) || message.elementId !== target.elementId) return;
    if (message.type === 'inspected') setInspected({ elementId: message.elementId, styles: message.styles });
    else if (message.type === 'range') setRange(message.start < message.end ? { elementId: message.elementId, start: message.start, end: message.end } : null);
    else if (message.type === 'shortcut') {
      if (message.shortcut === 'toolbar') focusBar();
      else if (element && lockedBy === null && (element.kind === 'text' || element.kind === 'button')) actions.mark(message.shortcut);
    }
  }

  function keyDown(event: KeyboardEvent): void {
    if (!target) return;
    if (event.altKey && event.key === 'F10') {
      event.preventDefault();
      return focusBar();
    }
    const mark = SHORTCUTS[event.key.toLowerCase()];
    if (!mark || !(event.ctrlKey || event.metaKey) || event.altKey || lockedBy !== null) return;
    if (event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) return;
    if (!element || (element.kind !== 'text' && element.kind !== 'button')) return;
    event.preventDefault();
    actions.mark(mark);
  }

  const cssSize = ({ width, height }: Size): Record<string, string> => ({ width: `${width}px`, height: `${height}px` });

  function render({ rects, bounds, scale }: LayerView): ReactElement {
    const box = rects.get(target!.elementId);
    const kind = element ? KIND_NAMES[element.kind] : null;
    const words = element?.runs?.map((run) => run.text).join('').trim() ?? '';
    const detail = element?.kind === 'text' ? BLOCK_NAMES[element.tag] : element?.kind === 'image' ? element.alt && `«${element.alt}»` : element?.kind === 'button' ? words && `«${words.slice(0, 40)}»` : '';
    const name = lockedBy !== null ? `${kind} bloqueado` : [kind, detail].filter(Boolean).join(' · ');
    const own = notice && notice.key === elementKey ? notice : null;
    const writing = typing === target!.elementId ? 'Editando texto · Enter guarda, Esc cancela' : conflict?.key === elementKey ? 'Cambió mientras editabas' : undefined;
    const items = element && (lockedBy !== null ? lockedItems(unlock, actions.comment) : toolbarItems({ element, styles: styleNow, range: picked, tokens: colorTokens([current!.file.content, ...current!.sheets]), destinations, compact, actions, adjusting: inspecting }));
    // An element moved out of view takes its bar with it; a canvas that cannot be measured hides nothing.
    const visible = box && (bounds.width === 0 || (box.x + box.width > 0 && box.y + box.height > bounds.top && box.x < bounds.width && box.y < bounds.height));
    return (
      <>
        {held.filter((id) => id !== target!.elementId && rects.has(id)).map((id) => (
          <span key={id} role="img" aria-label="Elemento bloqueado" className={styles.badge} style={{ left: rects.get(id)!.x + rects.get(id)!.width - 22, top: rects.get(id)!.y }}>
            {ICONS.lock}
          </span>
        ))}
        {visible && mark ? <span aria-hidden="true" className={`${styles.outline} ${styles[mark.tone]}`} style={{ left: box.x - 4, top: box.y - 4, width: box.width + 8, height: box.height + 8 }} /> : null}
        {/* Where the element is, which changes with the view. */}
        {visible && (mark || items) ? (
          <span role={mark ? 'status' : undefined} className={mark ? `${styles.tag} ${styles[`${mark.tone}Tag`]}` : styles.tag} style={{ left: Math.max(8, box.x), top: Math.min(box.y + box.height + 4, bounds.height - 20) }}>
            {writing ?? mark?.text ?? name}
          </span>
        ) : null}
        {visible && element && lockedBy === null && !wholeScreen && !writing && mark?.tone !== 'working' ? (
          <ResizeHandles
            key={elementKey}
            box={box}
            scale={scale}
            onPreview={(size) => inspectorActions.previewStyle(size && cssSize(size))}
            onResize={(size) => style(cssSize(size))}
          />
        ) : null}
        {visible && siblings && siblings.others.length > 0 && lockedBy === null && !writing && mark?.tone !== 'working' ? (
          <MoveHandle
            key={`move:${elementKey}:${siblings.at}`}
            name={quoted()}
            box={box}
            others={siblings.others.map((other) => ({ name: other.name, box: rects.get(other.id) }))}
            at={siblings.at}
            onMove={moveTo}
          />
        ) : null}
        {/* While the agent works on it, its bar is out of the way. */}
        {visible && items && mark?.tone !== 'working' ? (
          <>
            <ElementToolbar
              key={elementKey}
              ref={bar}
              name={lockedBy !== null ? 'Elemento bloqueado' : kind!}
              items={items}
              anchor={box}
              bounds={bounds}
              compact={compact}
              onEscape={() => bar.current?.closest('[data-element-area]')?.querySelector<HTMLElement>('iframe[tabindex="0"]')?.focus()}
            />
          </>
        ) : null}
        {compare && compare.key === elementKey && design!.revision <= compare.revision && look() && !writing && onUndo ? (
          <CompareBar
            before={compare.before}
            after={look()!}
            title={design!.title}
            disabled={saving}
            onUndo={() => {
              setCompare(null);
              onUndo();
            }}
          />
        ) : null}
        <p role="status" className={`${styles.notice}`}>
          {own && !own.problem ? own.text : ''}
        </p>
        <p role="alert" className={`${styles.notice} ${styles.problem}`}>
          {own?.problem ? own.text : ''}
        </p>
      </>
    );
  }

  const wholeScreen = element?.tag === 'body';
  const inspector =
    inspecting && target && element && !wholeScreen
      ? {
          title: KIND_NAMES[element.kind],
          body: (
            <ElementInspector
              key={elementKey}
              element={element}
              styles={styleNow}
              colors={colorTokens([current!.file.content, ...current!.sheets])}
              lengths={lengthTokens([current!.file.content, ...current!.sheets])}
              locked={lockedBy !== null}
              conflict={conflict?.key === elementKey ? conflict : null}
              onDiscard={() => setConflict(null)}
              actions={inspectorActions}
            />
          ),
        }
      : null;

  return {
    wholeScreen,
    inspector,
    saving,
    lost: gone ?? lost,
    keyDown,
    layer: target ? { measure: [...new Set([target.elementId, ...held, ...(siblings?.others.map((other) => other.id) ?? [])])].slice(0, DESIGN_BRIDGE_RECTS_MAX), locked: held, link, onMessage: receive, render } : undefined,
  };
}
