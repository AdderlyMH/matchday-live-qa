import { COPY } from './copy';

/** Shown while a connection is down: a polite status. */
export function ConnectionNotice() {
  return (
    <div className="connection-banner" data-testid="connection-banner" role="status">
      {COPY.reconnecting}
    </div>
  );
}
