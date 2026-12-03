'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTransition } from 'react';

import { NETWORKS, type ExplorerNetwork } from '../lib/config';
import { NETWORK } from '../lib/constants';
import { networkSwitchHref } from '../lib/network-switch';
import { Select } from './board/select';

function store(id: ExplorerNetwork['id']): boolean {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${NETWORK.cookie}=${id}; Path=/; Max-Age=${NETWORK.maxAgeSeconds}; SameSite=Lax${secure}`;
  return document.cookie.split('; ').includes(`${NETWORK.cookie}=${id}`);
}

export function NetworkSelect({
  selected,
  mainnetOpen,
}: {
  selected: ExplorerNetwork['id'];
  mainnetOpen: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [, startTransition] = useTransition();
  const options = Object.values(NETWORKS).map((network) => ({
    id: network.id,
    label: network.label.replace('Solana ', ''),
    icon: network.icon,
    ...(network.id === NETWORKS.mainnet.id && !mainnetOpen
      ? { hint: 'soon', disabled: true }
      : {}),
  }));
  return (
    <Select
      label="Network"
      options={options}
      selected={selected}
      onChange={(id) => {
        if (id === selected || !store(id)) return;
        const list = networkSwitchHref(
          pathname,
          new URLSearchParams(search.toString()),
        );
        startTransition(() => (list ? router.push(list) : router.refresh()));
      }}
      triggerClassName="border-transparent bg-transparent shadow-none hover:border-transparent hover:bg-raised"
    />
  );
}
