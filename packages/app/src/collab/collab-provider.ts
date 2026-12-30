/**
 * The app's `HocuspocusProvider`, with the two things the stock one does not give: an honest "saved", and an
 * end to the session when the server closes the document.
 */
import { HocuspocusProvider, WebSocketStatus, type HocuspocusProviderConfiguration } from '@hocuspocus/provider';

export interface CollabSaveState {
  /** Everything typed here is known to be on the server, and the document is still open there. */
  saved: boolean;
  /** The server rejected an update, or took the document away. What it did not have stays in this tab only. */
  closedByServer: boolean;
}

/** Assumes its own socket (a `url`, not a shared `websocketProvider`). */
class OwnSocketProvider extends HocuspocusProvider {
  override startSync(): void {
    // What was typed offline waits in the socket's queue, one message and one ack each, but the counter
    // restarts here at 1: the first of those acks would take it to 0 with the rest still to be applied.
    // The sync handshake that starts now carries all of it, so the queue is dropped.
    // Private in the types of the pinned 4.7.0; the reconnect test fails if a new version moves it.
    (this.configuration.websocketProvider as unknown as { messageQueue: unknown[] }).messageQueue = [];
    super.startSync();
  }
}

export function createCollabProvider(configuration: HocuspocusProviderConfiguration, onChange: (state: CollabSaveState) => void): HocuspocusProvider {
  const provider = new OwnSocketProvider(configuration);
  const socket = provider.configuration.websocketProvider;
  let closedByServer = false;

  const report = (): void => {
    const pending = provider.authorizedScope !== 'readonly' && provider.hasUnsyncedChanges;
    onChange({ closedByServer, saved: !closedByServer && provider.synced && !pending });
  };
  // Staying connected would only resend what was refused, every 30 s, and be refused again.
  const end = (): void => {
    closedByServer = true;
    socket.disconnect();
    report();
  };

  provider.on('synced', report);
  provider.on('unsyncedChanges', report);
  provider.on('authenticationFailed', end);
  // With the socket still up, `close` is the server closing this document; otherwise the socket dropped.
  provider.on('close', () => (socket.status === WebSocketStatus.Connected ? end() : report()));

  return provider;
}
