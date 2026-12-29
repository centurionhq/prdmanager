/**
 * The isolated frame of a design (ADR-013 D2, D8). `allow-same-origin` is never added: with scripts allowed it
 * would let the design take the isolation off.
 */
import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject, type ReactElement } from 'react';
import type { DesignBridgeCommand } from '@prdm/contracts';
import { bridgeMessageSchema, newBridgeSession, type BridgeMessage } from './preview-protocol';
import styles from './DesignFrame.module.css';

export interface DesignFrameProps {
  readonly src: string;
  readonly title: string;
  readonly style: CSSProperties;
  /** An inactive frame takes no input and is not part of the tab order. */
  readonly active?: boolean;
  /** The element the bridge outlines; `null` for none. */
  readonly highlight?: string | null;
  readonly onMessage: (message: BridgeMessage) => void;
  /** Elements whose place the bridge is asked to report, and those a person locked (SDD-163). */
  readonly measure?: readonly string[];
  readonly locked?: readonly string[];
  /** Elements a change of a shared style reached, to outline. */
  readonly changed?: readonly string[];
  /** The one slide of a deck this frame shows (SDD-154 F5-21). */
  readonly slide?: { readonly id: string; readonly presenting: boolean };
  /** Play, pause or start over its animations; `at` tells one request from the next. */
  readonly animate?: { readonly action: 'play' | 'pause' | 'restart'; readonly at: number };
  /** Takes the way to say something to this frame while it is the one in use. */
  readonly link?: BridgeLink;
}

/** How often a refused screen is asked for again before saying so (WO-1128). */
export const BUSY_RETRIES_MAX = 8;
/** Spreads the frames refused at the same time, more each try. */
const BUSY_JITTER_MS = 250;

export type BridgeSend = (command: DesignBridgeCommand) => void;
export type BridgeLink = MutableRefObject<BridgeSend | null>;

/**
 * Mount with `key={src}`: the channel is handed to the first document only, never to one it navigated to.
 * A screen the preview origin is too busy to give is loaded again in a new frame after the wait it says; only
 * when that stops working is `busy` passed on.
 */
export function DesignFrame({ src, title, style, active = true, highlight = null, onMessage, measure, locked, link, changed, slide, animate }: DesignFrameProps): ReactElement {
  const port = useRef<MessagePort | null>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const refused = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(
    () => () => {
      clearTimeout(retry.current);
      port.current?.close();
    },
    [],
  );

  useEffect(() => {
    if (ready) port.current?.postMessage({ type: 'highlight', elementId: highlight });
  }, [ready, highlight]);

  useEffect(() => {
    if (ready && slide) port.current?.postMessage({ type: 'slide', slideId: slide.id, presenting: slide.presenting });
  }, [ready, slide?.id, slide?.presenting]);

  // A request made before this frame was the one in use is not for it.
  const asking = useRef(animate?.at);
  useEffect(() => {
    if (!ready || !animate || asking.current === animate.at) return;
    asking.current = animate.at;
    port.current?.postMessage({ type: 'animation', action: animate.action });
  }, [ready, animate?.at]);

  const outlined = changed?.join() ?? '';
  const wasOutlined = useRef('');
  useEffect(() => {
    if (!ready || wasOutlined.current === outlined) return;
    wasOutlined.current = outlined;
    port.current?.postMessage({ type: 'mark', elementIds: changed ?? [] });
  }, [ready, outlined]);

  // Compared by what they say: a new list of the same ids is not asked for again.
  const measured = measure?.join() ?? '';
  const held = locked?.join() ?? '';
  const asked = useRef({ measured: '', held: '' });
  useEffect(() => {
    if (!ready || !port.current) return;
    if (asked.current.measured !== measured) port.current.postMessage({ type: 'measure', elementIds: measure ?? [] });
    if (asked.current.held !== held) port.current.postMessage({ type: 'locked', elementIds: locked ?? [] });
    asked.current = { measured, held };
  }, [ready, measured, held]);

  useEffect(() => {
    if (!ready || !link) return undefined;
    const send: BridgeSend = (command) => port.current?.postMessage(command);
    link.current = send;
    return () => {
      if (link.current === send) link.current = null;
    };
  }, [ready, link]);

  function connect(frame: HTMLIFrameElement): void {
    if (port.current || !frame.contentWindow) return;
    const channel = new MessageChannel();
    const session = newBridgeSession();
    port.current = channel.port1;
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const parsed = bridgeMessageSchema.safeParse(event.data);
      if (!parsed.success || parsed.data.session !== session) return;
      if (parsed.data.type === 'busy' && refused.current < BUSY_RETRIES_MAX) {
        refused.current += 1;
        setWaiting(true);
        retry.current = setTimeout(
          () => {
            port.current?.close();
            port.current = null;
            setWaiting(false);
            setAttempt((n) => n + 1);
          },
          parsed.data.retryAfter * 1000 + Math.random() * BUSY_JITTER_MS * refused.current,
        );
        return;
      }
      if (parsed.data.type === 'ready') setReady(true);
      handler.current(parsed.data);
    };
    // An opaque origin cannot be named as a target; the message carries only the port and the session.
    frame.contentWindow.postMessage({ type: 'cn-init', session }, '*', [channel.port2]);
  }

  return (
    <iframe
      key={attempt}
      className={styles.frame}
      title={title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      tabIndex={active ? 0 : -1}
      inert={!active}
      style={waiting ? { ...style, visibility: 'hidden' } : style}
      onLoad={(event) => connect(event.currentTarget)}
    />
  );
}
