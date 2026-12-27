// One link in a workbook's prose. `lib/outwardLink.ts` decides where it goes.
import { use } from 'react';
import { PlatformLink } from '@immediately-run/sdk/platformLink';
import { TinkerableContext } from '@immediately-run/sdk/TinkerableContext';
import { openExternalOnClick, outwardRoute } from '../../../lib/outwardLink.ts';

export default function ProseLink({ href, label }: { href: string; label: string }) {
  const { outerHref } = use(TinkerableContext);
  const route = outwardRoute(href, outerHref);
  if (route.kind === 'none') return label;
  if (route.kind === 'text') return label === href ? label : `${label} (${href})`;
  if (route.kind === 'platform') return <PlatformLink path={route.path}>{label}</PlatformLink>;
  const web = !/^(mailto:|#)/i.test(href);
  return (
    <a
      href={href}
      {...(web ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
      onClick={route.kind === 'external' ? openExternalOnClick(href) : undefined}
    >
      {label}
    </a>
  );
}
