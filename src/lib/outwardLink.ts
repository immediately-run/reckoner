// Where a link in a workbook's prose goes (IR-385).
//
// The frame a workbook runs in may not open windows, so an `<a target="_blank">` does
// nothing by itself. The host does it: it navigates to its own pages, and it opens an
// `https:` address elsewhere in a new tab. It refuses other web addresses, so those are
// shown as text for the reader to copy.
import { openExternal } from '@immediately-run/sdk/openExternal';

export type OutwardRoute =
  /** A page of the host itself, as a root-relative path. */
  | { kind: 'platform'; path: string }
  /** An `https:` address elsewhere: the host opens it. */
  | { kind: 'external' }
  /** A web address the host won't open (`http:`, or one with a name and password in it). */
  | { kind: 'text' }
  /** `mailto:`, `#section`, and every link when there is no host to ask (`vite dev`). */
  | { kind: 'plain' }
  /** Not a kind of link a workbook may hold: only its words are shown. */
  | { kind: 'none' };

export function outwardRoute(href: string, outerHref: string | null | undefined): OutwardRoute {
  if (!/^(https?:|mailto:|#|\/)/i.test(href)) return { kind: 'none' };
  if (!outerHref || /^(mailto:|#)/i.test(href)) return { kind: 'plain' };
  let target: URL;
  let host: URL;
  try {
    host = new URL(outerHref);
    target = new URL(href, host);
  } catch {
    return { kind: 'text' };
  }
  if (target.username || target.password) return { kind: 'text' };
  if (target.origin === host.origin) return { kind: 'platform', path: `${target.pathname}${target.search}${target.hash}` };
  return { kind: target.protocol === 'https:' ? 'external' : 'text' };
}

/** The click handler for an `external` link. The host is asked inside the click, because it
 *  opens nothing without one. */
export function openExternalOnClick(href: string) {
  return (event: { preventDefault(): void }): void => {
    event.preventDefault();
    openExternal(href).catch((error: unknown) => {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'unsupported') window.open(href, '_blank', 'noreferrer');
      // `declined` is the reader saying no. Any other refusal is the host's to explain.
      else if (code !== 'declined') console.warn(`[reckoner] the host did not open ${href}: ${String(code ?? error)}`);
    });
  };
}
