/**
 * The observable contract of one DOM state, read through shared element ids
 * only (test-plan/element-ids.md): which shared ids exist, in what order,
 * with what text, tag, place and accessibility attributes; which one has
 * focus; what the announcer says; and the page's data-overlay-version.
 *
 * The parity trace (parity.ts) records one per scenario step in a real
 * browser; the tv-web component tests (test/component/overlay-*.test.tsx)
 * record them in jsdom, to compare overlay v1 and v2 with the same rules.
 *
 * `captureContract` is serialised into the page by page.evaluate: it must
 * stay self-contained (no imports, no closures over module scope).
 */

/** Shared ids: exact ones (`ad-overlay`) and keyed ones by prefix (`poll-option--`). */
export interface SharedIds {
  exact: string[];
  prefixes: string[];
}

export interface ContractElement {
  tag: string;
  /** Nearest ancestor with a shared id, then the tags down to the parent: "app-root/main". */
  path: string;
  visible: boolean;
  /** Own text: a descendant with a shared id is written {id} (its text is its own entry); whitespace collapsed. */
  text: string;
  attrs: Record<string, string>;
}

export interface DomContract {
  overlayVersion: string | null;
  order: string[];
  elements: Record<string, ContractElement>;
  /** Shared id of document.activeElement (its tag name if it has none, null if nothing). */
  focus: string | null;
  announcer: string | null;
}

/** The attributes that change what assistive technology or the D-pad sees. */
export const CONTRACT_ATTRIBUTES = [
  'role',
  'aria-label',
  'aria-labelledby',
  'aria-describedby',
  'aria-pressed',
  'aria-live',
  'aria-atomic',
  'aria-hidden',
  'aria-disabled',
  'tabindex',
  'type',
  'disabled',
  'hidden',
];

/**
 * The shared ids of element-ids.md: the backticked id in the first cell of
 * each table row. `feed-item--<event id>` becomes the prefix `feed-item--`.
 */
export function readSharedIds(markdown: string): SharedIds {
  const exact: string[] = [];
  const prefixes: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (!match) continue;
    const id = match[1]!;
    const keyed = /^([a-z][a-z0-9-]*--)<[^>]+>$/.exec(id);
    if (keyed) prefixes.push(keyed[1]!);
    else if (/^[a-z][a-z0-9-]*$/.test(id)) exact.push(id);
  }
  return { exact, prefixes };
}

export function captureContract(shared: SharedIds, attributes: string[]): DomContract {
  const isShared = (id: string | null): id is string =>
    id !== null && (shared.exact.includes(id) || shared.prefixes.some((p) => id.startsWith(p)));
  const sharedId = (el: Element): string | null => {
    const id = el.getAttribute('data-testid');
    return isShared(id) ? id : null;
  };

  const ownText = (el: Element): string => {
    let text = '';
    const walk = (node: Node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === 3) text += child.textContent ?? '';
        else if (child.nodeType === 1 && sharedId(child as Element) === null) walk(child);
        else if (child.nodeType === 1) text += `{${sharedId(child as Element)}}`;
      }
    };
    walk(el);
    return text.replace(/\s+/g, ' ').trim();
  };

  const pathOf = (el: Element): string => {
    const tags: string[] = [];
    let node = el.parentElement;
    while (node && node !== document.body && node !== document.documentElement) {
      const id = sharedId(node);
      if (id !== null) return `${id}/${tags.reverse().join('>')}`;
      tags.push(node.tagName.toLowerCase());
      node = node.parentElement;
    }
    return `/${tags.reverse().join('>')}`;
  };

  const visible = (el: Element): boolean => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return (
      box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    );
  };

  const order: string[] = [];
  const elements: Record<string, ContractElement> = {};
  for (const el of Array.from(document.querySelectorAll('[data-testid]'))) {
    const id = sharedId(el);
    if (id === null) continue;
    order.push(id);
    const attrs: Record<string, string> = {};
    for (const name of attributes) {
      const value = el.getAttribute(name);
      if (value !== null) attrs[name] = value;
    }
    // A repeated id (a duplicate feed item, I3) keeps the first: the order list still shows both.
    elements[id] ??= {
      tag: el.tagName.toLowerCase(),
      path: pathOf(el),
      visible: visible(el),
      text: ownText(el),
      attrs,
    };
  }

  const active = document.activeElement;
  const announcer = document.querySelector('[data-testid="announcer"]');
  return {
    overlayVersion:
      document.querySelector('[data-overlay-version]')?.getAttribute('data-overlay-version') ??
      null,
    order,
    elements,
    focus: active ? (active.getAttribute('data-testid') ?? active.tagName.toLowerCase()) : null,
    announcer: announcer === null ? null : (announcer.textContent ?? ''),
  };
}
