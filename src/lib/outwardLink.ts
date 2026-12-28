// Where a link in a workbook's prose goes (IR-385).
//
// A tab that the workbook's frame opens itself inherits the frame's sandbox, and a frame
// that may not open windows opens none. So the host does it: it navigates to its own pages,
// and it opens an `https:` address elsewhere in a new tab. It refuses other web addresses,
// so those are shown as text for the reader to copy.
import { openExternal } from '@immediately-run/sdk/openExternal';

export type OutwardRoute =
  /** A page of the host itself, as a root-relative path. */
  | { kind: 'platform'; path: string }
  /** An `https:` address elsewhere: the host opens it. `url` is complete, because the host
   *  takes no relative address (`//example.com`). */
  | { kind: 'external'; url: string }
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
  if (target.origin === host.origin) {
    // As a path, `//x` would name another host.
    if (target.pathname.startsWith('//')) return { kind: 'text' };
    return { kind: 'platform', path: `${target.pathname}${target.search}${target.hash}` };
  }
  return target.protocol === 'https:' ? { kind: 'external', url: target.href } : { kind: 'text' };
}

/** The click handler for an `external` link. The host is asked inside the click, because it
 *  opens nothing without one. It shows nothing when it refuses, so `onRefused` has to. */
export function openExternalOnClick(url: string, onRefused: () => void) {
  return (event: { preventDefault(): void }): void => {
    event.preventDefault();
    openExternal(url).catch((error: unknown) => {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'unsupported') window.open(url, '_blank', 'noreferrer');
      // `declined` is the reader saying no.
      else if (code !== 'declined') {
        console.warn(`[reckoner] the host did not open ${url}: ${String(code ?? error)}`);
        onRefused();
      }
    });
  };
}
