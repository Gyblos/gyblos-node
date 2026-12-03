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
