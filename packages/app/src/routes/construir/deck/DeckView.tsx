/**
 * The speaker's view (SDD-154 F5-21, canvas `Construir-Deck-Presentar`): the slide being shown, the one that
 * follows, the notes and the time, beside the chat. The projection goes in another window, without the notes.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { errorMessage } from '../../../api/error-message.js';
import { Button } from '../../../components/Button/Button.js';
import { SlideFrame } from '../../../components/SlideNavigator/SlideFrame.js';
import { SlideNavigator } from '../../../components/SlideNavigator/SlideNavigator.js';
import { projectBasePath } from '../../../components/shell/project-nav.js';
import { openDeckChannel, type DeckChannel } from './deck-channel.js';
import { SLIDE_KEYS, stepSlide, type Slide, type SlideStep } from './deck-source.js';
import styles from './Deck.module.css';
import { SlideNotes } from './SlideNotes.js';
import { usePreviewUrl } from './use-preview-url.js';
import { deckMessages } from './deck.messages.js';

export interface DeckViewProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly designId: string;
  readonly revision: number;
  readonly slides: readonly Slide[];
  /** The slide the presentation starts on. */
  readonly start?: string;
  readonly onSlide: (slideId: string) => void;
  readonly onExit: () => void;
}

const clock = (seconds: number): string => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

export function DeckView({ orgSlug, projectSlug, designId, revision, slides, start, onSlide, onExit }: DeckViewProps): ReactElement | null {
  const [at, setAt] = useState(start ?? slides[0]?.id ?? '');
  const [seconds, setSeconds] = useState(0);
  const address = usePreviewUrl(orgSlug, projectSlug, designId, revision);
  const view = useRef<HTMLDivElement>(null);
  const channel = useRef<DeckChannel | null>(null);
  const slide = slides.find((candidate) => candidate.id === at) ?? slides[0];
  const latest = useRef({ slides, slide, revision });
  latest.current = { slides, slide, revision };

  const go = (slideId: string): void => {
    if (!latest.current.slides.some((candidate) => candidate.id === slideId)) return;
    setAt(slideId);
    onSlide(slideId);
  };
  const step = (to: SlideStep): void => go(stepSlide(latest.current.slides, latest.current.slide?.id ?? '', to));

  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    view.current?.focus({ preventScroll: true });
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    channel.current = openDeckChannel(designId, (message) => {
      if (message.type === 'show') go(message.slideId);
      else if (latest.current.slide) channel.current?.say({ type: 'show', slideId: latest.current.slide.id, revision: latest.current.revision });
    });
    return () => channel.current?.close();
  }, [designId]);

  const shownId = slide?.id;
  useEffect(() => {
    if (shownId !== undefined) channel.current?.say({ type: 'show', slideId: shownId, revision });
  }, [shownId, revision]);

  // On the window: a button that runs out of slides loses the focus, and the keys must go on working.
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event) => {
    const target = event.target as Node;
    // Typing in the chat beside it is not turning pages.
    if (target !== document.body && !view.current?.contains(target)) return;
    if (event.key === 'Escape') return onExit();
    // A space on a button presses it.
    const to = event.key === ' ' && !(target instanceof HTMLButtonElement) ? 'next' : SLIDE_KEYS[event.key];
    if (!to || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    step(to);
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent): void => keys.current(event);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  if (!slide) return null;
  const t = deckMessages();
  const next = slides[slide.number];

  return (
    <div ref={view} className={styles.presenter} role="group" aria-label={t.presentation} tabIndex={-1}>
      <div className={styles.presenterHead}>
        <h2 className={styles.title}>{t.speakerView}</h2>
        <span className={styles.time}>
          {t.position(slide.number, slides.length)} · <time>{clock(seconds)}</time>
        </span>
        <Button size="sm" onClick={() => window.open(`${projectBasePath(orgSlug, projectSlug)}/construir/proyeccion/${encodeURIComponent(designId)}`, 'cn-proyeccion', 'noopener')}>
          {t.openProjection}
        </Button>
        <Button size="sm" variant="ghost" onClick={onExit}>
          {t.exit}
        </Button>
      </div>
      {address.error !== null ? (
        <p role="alert" className={styles.hint}>
          {t.loadFailed(errorMessage(address.error))}
        </p>
      ) : null}
      {address.data ? (
        <SlideFrame src={address.data} title={t.slideFrame(slide.number)} slideId={slide.id} presenting active onMessage={(message) => (message.type === 'slide-key' ? step(message.to) : message.type === 'escape' ? onExit() : undefined)} />
      ) : null}
      <SlideNavigator number={slide.number} total={slides.length} onStep={step} />
      <div className={styles.below}>
        {next && address.data ? (
          <div className={styles.next}>
            <h3 className={styles.label}>{t.next}</h3>
            <SlideFrame src={address.data} title={t.nextFrame(next.number)} slideId={next.id} />
          </div>
        ) : null}
        <SlideNotes notes={slide.notes} />
      </div>
    </div>
  );
}
