import type { ReactNode } from 'react';

import { desktopLinkUrl } from '../links/handlers';
import type { DesktopLink } from '../links/model';
import { useDesktopNetwork } from './DesktopNetworkState';

export function DesktopLinkAnchor({
  kind,
  value,
  label,
  children,
}: {
  kind: DesktopLink;
  value?: string;
  label?: string;
  children: ReactNode;
}) {
  const { network } = useDesktopNetwork();
  return (
    <a
      className="ui-receipt-link"
      href={desktopLinkUrl(kind, value, network) ?? undefined}
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        void window.desktopLinks?.open(kind, value).catch(() => false);
      }}
    >
      {children}
    </a>
  );
}
