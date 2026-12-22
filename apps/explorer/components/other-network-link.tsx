'use client';

import { usePathname } from 'next/navigation';

import type { ExplorerNetwork } from '../lib/config';
import { NETWORK } from '../lib/constants';
import { CONTROL_BUTTON } from './board/button';

export function OtherNetworkLink({ id }: { id: ExplorerNetwork['id'] }) {
  const pathname = usePathname();
  return (
    <a
      className={CONTROL_BUTTON}
      href={`${pathname}?${NETWORK.param}=${id}`}
    >
      Open on {id}
    </a>
  );
}
