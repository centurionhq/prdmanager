/**
 * The isolated frame of a design (ADR-013 D2, D8). `allow-same-origin` is never added: with scripts allowed it
 * would let the design take the isolation off.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';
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
}

/** Mount with `key={src}`: the channel is handed to the first document only, never to one it navigated to. */
export function DesignFrame({ src, title, style, active = true, highlight = null, onMessage }: DesignFrameProps): ReactElement {
  const port = useRef<MessagePort | null>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;
  const [ready, setReady] = useState(false);

  useEffect(() => () => port.current?.close(), []);

  useEffect(() => {
    if (ready) port.current?.postMessage({ type: 'highlight', elementId: highlight });
  }, [ready, highlight]);

  function connect(frame: HTMLIFrameElement): void {
    if (port.current || !frame.contentWindow) return;
    const channel = new MessageChannel();
    const session = newBridgeSession();
    port.current = channel.port1;
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const parsed = bridgeMessageSchema.safeParse(event.data);
      if (!parsed.success || parsed.data.session !== session) return;
      if (parsed.data.type === 'ready') setReady(true);
      handler.current(parsed.data);
    };
    // An opaque origin cannot be named as a target; the message carries only the port and the session.
    frame.contentWindow.postMessage({ type: 'cn-init', session }, '*', [channel.port2]);
  }

  return (
    <iframe
      className={styles.frame}
      title={title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      tabIndex={active ? 0 : -1}
      inert={!active}
      style={style}
      onLoad={(event) => connect(event.currentTarget)}
    />
  );
}
