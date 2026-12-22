'use client';

import { usePathname } from 'next/navigation';

import type { ExplorerNetwork } from '../lib/config';
import { NETWORK } from '../lib/constants';

export function OtherNetworkLink({ id }: { id: ExplorerNetwork['id'] }) {
  const pathname = usePathname();
  return (
    <a
      className="text-sm text-muted underline-offset-2 hover:text-ink hover:underline"
      href={`${pathname}?${NETWORK.param}=${id}`}
    >
      Open on {id}
    </a>
  );
}
