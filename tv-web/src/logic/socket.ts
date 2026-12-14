/**
 * The small socket surface the live and vote clients use, so tests can drive a
 * fake one by hand. `browserSocketFactory` wraps a real WebSocket.
 */
export interface ClientSocket {
  onOpen(listener: () => void): void;
  onMessage(listener: (data: unknown) => void): void;
  onClose(listener: (code: number) => void): void;
  close(): void;
}

export type SocketFactory = (url: string) => ClientSocket;

/** Down until the first message of a connection arrives. */
export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

/** The part of the WebSocket constructor the factory needs. */
export type WebSocketConstructor = new (
  url: string,
) => Pick<WebSocket, 'addEventListener' | 'close'>;

export function browserSocketFactory(Ctor: WebSocketConstructor): SocketFactory {
  return (url) => {
    const ws = new Ctor(url);
    let closed = false;
    let closeListener: (code: number) => void = () => undefined;
    // An error is always followed by a close event; only the close is reported.
    ws.addEventListener('close', (event) => {
      if (closed) return;
      closed = true;
      closeListener(event.code);
    });
    return {
      onOpen: (listener) => ws.addEventListener('open', () => listener()),
      onMessage: (listener) => ws.addEventListener('message', (event) => listener(event.data)),
      onClose: (listener) => {
        closeListener = listener;
      },
      close: () => ws.close(),
    };
  };
}

/** Turns `/live-sim` (or a full http(s) URL) plus a path into a ws(s) URL on the page's origin. */
export function toWebSocketUrl(base: string, path: string, pageUrl: string): string {
  const url = new URL(`${base}${path}`, pageUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/** Turns `/live-sim` (or a full URL) plus a path into an absolute http(s) URL. */
export function toHttpUrl(base: string, path: string, pageUrl: string): string {
  return new URL(`${base}${path}`, pageUrl).toString();
}
