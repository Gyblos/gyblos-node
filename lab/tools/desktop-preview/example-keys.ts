// Browser-only API key summaries for the connection review.
export function exampleKeys(kind: string | null) {
  const sampleKey = {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Coding tools',
    limitAtomic: '10000',
    spentAtomic: '2000',
    settledAtomic: '2000',
    approvedAtomic: '0',
    reservedAtomic: '0',
    revoked: false,
  };
  if (kind === 'empty') return [];
  if (kind === 'crew')
    return [
      {
        ...sampleKey,
        name: 'Ana · laptop',
        spentAtomic: '3200',
        settledAtomic: '3000',
        approvedAtomic: '200',
        reservedAtomic: '200',
      },
      {
        ...sampleKey,
        id: '00000000-0000-4000-8000-000000000003',
        name: 'Rafa · desktop',
        limitAtomic: '5000',
        spentAtomic: '800',
        settledAtomic: '700',
        approvedAtomic: '100',
        reservedAtomic: '100',
      },
      {
        ...sampleKey,
        id: '00000000-0000-4000-8000-000000000005',
        name: 'Design team',
        limitAtomic: '30000',
        spentAtomic: '5400',
        settledAtomic: '5400',
        approvedAtomic: '0',
        reservedAtomic: '0',
      },
      {
        ...sampleKey,
        id: '00000000-0000-4000-8000-000000000006',
        name: 'Coding agents',
        limitAtomic: '50000',
        spentAtomic: '12800',
        settledAtomic: '12000',
        approvedAtomic: '800',
        reservedAtomic: '800',
      },
      {
        ...sampleKey,
        id: '00000000-0000-4000-8000-000000000007',
        name: 'Staging backend',
        limitAtomic: '20000',
        spentAtomic: '1500',
        settledAtomic: '1500',
        approvedAtomic: '0',
        reservedAtomic: '0',
      },
      {
        ...sampleKey,
        id: '00000000-0000-4000-8000-000000000004',
        name: 'Old shared key',
        limitAtomic: '20000',
        spentAtomic: '4000',
        settledAtomic: '4000',
        revoked: true,
      },
    ];
  return [
    sampleKey,
    {
      ...sampleKey,
      id: '00000000-0000-4000-8000-000000000003',
      name: 'Research',
      limitAtomic: '50000',
      spentAtomic: '0',
      settledAtomic: '0',
    },
    {
      ...sampleKey,
      id: '00000000-0000-4000-8000-000000000004',
      name: 'Old laptop',
      limitAtomic: '20000',
      spentAtomic: '4000',
      settledAtomic: '4000',
      revoked: true,
    },
  ];
}

export const CREW_KEY_META: Record<
  string,
  { holderType: string; requests: number; lastUseMinutesAgo: number }
> = {
  '00000000-0000-4000-8000-000000000002': {
    holderType: 'person',
    requests: 41,
    lastUseMinutesAgo: 130,
  },
  '00000000-0000-4000-8000-000000000003': {
    holderType: 'person',
    requests: 12,
    lastUseMinutesAgo: 26,
  },
  '00000000-0000-4000-8000-000000000005': {
    holderType: 'team',
    requests: 87,
    lastUseMinutesAgo: 312,
  },
  '00000000-0000-4000-8000-000000000006': {
    holderType: 'agents',
    requests: 203,
    lastUseMinutesAgo: 4,
  },
  '00000000-0000-4000-8000-000000000007': {
    holderType: 'backend',
    requests: 18,
    lastUseMinutesAgo: 1500,
  },
  '00000000-0000-4000-8000-000000000004': {
    holderType: 'person',
    requests: 63,
    lastUseMinutesAgo: 20160,
  },
};
