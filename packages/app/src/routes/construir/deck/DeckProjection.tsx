/**
 * What the projector shows (SDD-154 F5-21): one slide over the whole window, without the notes, which are not
 * even in the page the frame is given. It follows the speaker's view and tells it when a key turns the page here.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useParams } from 'react-router';
import { useProjectShellContext } from '../../ProjectShell.js';
import { SlideFrame } from '../../../components/SlideNavigator/SlideFrame.js';
import { getDesign, getDesignFile } from '../../../api/design.js';
import { errorMessage } from '../../../api/error-message.js';
import { useLoad } from '../use-load.js';
import { openDeckChannel, type DeckChannel } from './deck-channel.js';
import { readSlides, SLIDE_KEYS, stepSlide, type SlideStep } from './deck-source.js';
import styles from './Deck.module.css';
import { usePreviewUrl } from './use-preview-url.js';
import { deckMessages } from './deck.messages.js';

function Projection({ orgSlug, projectSlug, designId, first }: { orgSlug: string; projectSlug: string; designId: string; first: number }): ReactElement {
  // The speaker says which revision it is on: the deck may change while it is presented.
  const [revision, setRevision] = useState(first);
  const address = usePreviewUrl(orgSlug, projectSlug, designId, revision);
  const source = useLoad(`${designId}:${revision}`, async () => readSlides((await getDesignFile(orgSlug, projectSlug, designId, 'index.html')).content));
  const [at, setAt] = useState<string | null>(null);
  const channel = useRef<DeckChannel | null>(null);
  const slides = source.data ?? [];
  const last = useRef<string | null>(null);
  // A slide this revision does not have yet keeps the one on screen.
  const shown = slides.find((slide) => slide.id === at) ?? slides.find((slide) => slide.id === last.current) ?? slides[0];
  last.current = shown?.id ?? last.current;
  const latest = useRef({ slides, shown });
  latest.current = { slides, shown };

  const turn = (step: SlideStep): void => {
    const { slides: all, shown: now } = latest.current;
    if (!now) return;
    const to = stepSlide(all, now.id, step);
    setAt(to);
    channel.current?.say({ type: 'show', slideId: to });
  };

  useEffect(() => {
    channel.current = openDeckChannel(designId, (message) => {
      if (message.type !== 'show') return;
      setAt(message.slideId);
      const said = message.revision;
      if (said !== undefined) setRevision((now) => Math.max(now, said));
    });
    channel.current?.say({ type: 'hello' });
    const keys = (event: KeyboardEvent): void => {
      const to = event.key === ' ' ? 'next' : SLIDE_KEYS[event.key];
      if (!to) return;
      event.preventDefault();
      turn(to);
    };
    window.addEventListener('keydown', keys);
    return () => {
      window.removeEventListener('keydown', keys);
      channel.current?.close();
    };
  }, [designId]);

  const error = address.error ?? source.error;
  const t = deckMessages();
  return (
    <main className={styles.projection} aria-label={t.projection}>
      {error !== null ? <p role="alert">{t.loadFailed(errorMessage(error))}</p> : null}
      {address.data && shown ? (
        <SlideFrame src={address.data} title={t.projectedSlide(shown.number)} slideId={shown.id} presenting active fill onMessage={(message) => (message.type === 'slide-key' ? turn(message.to) : undefined)} />
      ) : null}
    </main>
  );
}

export function DeckProjection(): ReactElement {
  const { orgSlug, projectSlug } = useProjectShellContext();
  const { designId = '' } = useParams();
  const design = useLoad(designId, async () => (await getDesign(orgSlug, projectSlug, designId)).design);
  if (design.error !== null) {
    return (
      <main className={styles.projection}>
        <p role="alert">{deckMessages().loadFailed(errorMessage(design.error))}</p>
      </main>
    );
  }
  return design.data ? <Projection orgSlug={orgSlug} projectSlug={projectSlug} designId={designId} first={design.data.revision} /> : <main className={styles.projection} aria-busy="true" />;
}
