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
    digestPrefix: '0123456789ab',
  };
  if (kind === 'empty') return [];
  if (kind === 'portal')
    return [
      {
        ...sampleKey,
        name: 'Ana',
        spentAtomic: '3200',
        settledAtomic: '3000',
        approvedAtomic: '200',
        reservedAtomic: '200',
      },
      {
        ...sampleKey,
        id: '00000000-0000-4000-8000-000000000003',
        name: 'Rafa',
        digestPrefix: '1a2b3c4d5e6f',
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
        digestPrefix: '2b3c4d5e6f7a',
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
        digestPrefix: '3c4d5e6f7a8b',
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
        digestPrefix: '4d5e6f7a8b9c',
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
        digestPrefix: '5e6f7a8b9c0d',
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
      digestPrefix: '123456789abc',
      limitAtomic: '50000',
      spentAtomic: '0',
      settledAtomic: '0',
    },
    {
      ...sampleKey,
      id: '00000000-0000-4000-8000-000000000004',
      name: 'Old laptop',
      digestPrefix: '23456789abcd',
      limitAtomic: '20000',
      spentAtomic: '4000',
      settledAtomic: '4000',
      revoked: true,
    },
  ];
}

export const PORTAL_KEY_META: Record<
  string,
  {
    holderType: string;
    requests: number;
    tokensIn: number;
    tokensOut: number;
    lastUseMinutesAgo: number;
    secret: string;
  }
> = {
  '00000000-0000-4000-8000-000000000002': {
    holderType: 'person',
    requests: 41,
    tokensIn: 38400,
    tokensOut: 12900,
    lastUseMinutesAgo: 130,
    secret: 'gyb_ana9f2k7xmpl4nq8wzd3h5vm2c',
  },
  '00000000-0000-4000-8000-000000000003': {
    holderType: 'person',
    requests: 12,
    tokensIn: 9800,
    tokensOut: 3100,
    lastUseMinutesAgo: 26,
    secret: 'gyb_rafa4t8bxmpl7qn2wj9kd6hz1y',
  },
  '00000000-0000-4000-8000-000000000005': {
    holderType: 'team',
    requests: 87,
    tokensIn: 71200,
    tokensOut: 22400,
    lastUseMinutesAgo: 312,
    secret: 'gyb_team6w3exmpl8rt5nc4vq9mb2s',
  },
  '00000000-0000-4000-8000-000000000006': {
    holderType: 'agents',
    requests: 203,
    tokensIn: 188600,
    tokensOut: 64700,
    lastUseMinutesAgo: 4,
    secret: 'gyb_agnt2h7jxmpl3kw6fq8zd4vn9p',
  },
  '00000000-0000-4000-8000-000000000007': {
    holderType: 'backend',
    requests: 18,
    tokensIn: 15300,
    tokensOut: 4800,
    lastUseMinutesAgo: 1500,
    secret: 'gyb_back5n9qxmpl2wt7rj4kh8cy6x',
  },
  '00000000-0000-4000-8000-000000000004': {
    holderType: 'person',
    requests: 63,
    tokensIn: 52100,
    tokensOut: 17200,
    lastUseMinutesAgo: 20160,
    secret: 'gyb_old8m3zxmpl6vn4qb2wj9tk5',
  },
};
