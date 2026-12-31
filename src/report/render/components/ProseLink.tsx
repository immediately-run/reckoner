// One link in a workbook's prose. `lib/outwardLink.ts` decides where it goes.
import { use, useState } from 'react';
import { PlatformLink } from '@immediately-run/sdk/platformLink';
import { TinkerableContext } from '@immediately-run/sdk/TinkerableContext';
import { openExternalOnClick, outwardRoute } from '../../../lib/outwardLink.ts';

export default function ProseLink({ href, label }: { href: string; label: string }) {
  const { outerHref } = use(TinkerableContext);
  const [refused, setRefused] = useState<string | null>(null);
  const route = outwardRoute(href, outerHref);
  if (route.kind === 'none') return label;
  if (route.kind === 'text') return label === href ? label : `${label} (${href})`;
  if (route.kind === 'platform') return <PlatformLink path={route.path}>{label}</PlatformLink>;
  if (route.kind === 'external') {
    const { url } = route;
    return (
      <>
        <a href={url} target="_blank" rel="noreferrer noopener" onClick={openExternalOnClick(url, () => setRefused(url))}>
          {label}
        </a>
        {/* The host won't open it: the address, for the reader to copy. */}
        {refused === url && label !== url && ` (${url})`}
      </>
    );
  }
  // Only a `#section` may navigate this frame. A `mailto:` that does replaces the workbook
  // with the browser's error page.
  return (
    <a href={href} {...(href.startsWith('#') ? {} : { target: '_blank', rel: 'noreferrer noopener' })}>
      {label}
    </a>
  );
}
