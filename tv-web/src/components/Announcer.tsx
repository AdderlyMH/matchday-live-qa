/** A polite live region for screen readers: goals and polls opening. Always mounted. */
export function Announcer({ text }: { text: string }) {
  return (
    <div className="visually-hidden" data-testid="announcer" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  );
}
