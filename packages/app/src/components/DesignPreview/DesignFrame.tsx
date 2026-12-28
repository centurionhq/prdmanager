/**
 * The isolated frame of a design (ADR-013 D2, D8). `allow-same-origin` is never added: with scripts allowed it
 * would let the design take the isolation off.
 */
import { useEffect, useRef, type CSSProperties, type ReactElement } from 'react';
import { BRIDGE_HANDSHAKE, bridgeMessageSchema, type BridgeMessage } from './preview-protocol';
import styles from './DesignPreview.module.css';

export interface DesignFrameProps {
  readonly src: string;
  readonly title: string;
  readonly style: CSSProperties;
  readonly onMessage: (message: BridgeMessage) => void;
}

/** Mount with `key={src}`: the channel is handed to the first document only, never to one it navigated to. */
export function DesignFrame({ src, title, style, onMessage }: DesignFrameProps): ReactElement {
  const port = useRef<MessagePort | null>(null);
  const handler = useRef(onMessage);
  handler.current = onMessage;

  useEffect(() => () => port.current?.close(), []);

  function connect(frame: HTMLIFrameElement): void {
    if (port.current || !frame.contentWindow) return;
    const channel = new MessageChannel();
    port.current = channel.port1;
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const parsed = bridgeMessageSchema.safeParse(event.data);
      if (parsed.success) handler.current(parsed.data);
    };
    // An opaque origin cannot be named as a target; the message carries nothing but the port.
    frame.contentWindow.postMessage(BRIDGE_HANDSHAKE, '*', [channel.port2]);
  }

  return (
    <iframe className={styles.frame} title={title} src={src} sandbox="allow-scripts" referrerPolicy="no-referrer" style={style} onLoad={(event) => connect(event.currentTarget)} />
  );
}
