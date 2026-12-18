import { COPY } from './copy';

/** The ad break cover: a labelled region with a title and one line. */
export function AdCover() {
  return (
    <section className="ad-overlay" data-testid="ad-overlay" aria-label={COPY.adRegionLabel}>
      <p className="ad-title">{COPY.adTitle}</p>
      <p className="ad-text">{COPY.adText}</p>
    </section>
  );
}
