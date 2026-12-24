'use client';

import { usePathname } from 'next/navigation';

import type { ExplorerNetwork } from '../lib/config';
import { NETWORK } from '../lib/constants';
import { CONTROL_BUTTON } from './board/button';
import { Icon } from './board/icon';
import { ForwardIcon } from './icons';

export function OtherNetworkLink({ id }: { id: ExplorerNetwork['id'] }) {
  const pathname = usePathname();
  return (
    <a className={CONTROL_BUTTON} href={`${pathname}?${NETWORK.param}=${id}`}>
      Open on {id}
      <Icon icon={ForwardIcon} className="size-3.5" />
    </a>
  );
}
