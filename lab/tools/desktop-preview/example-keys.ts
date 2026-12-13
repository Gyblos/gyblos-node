import { PREVIEW } from './constants';

// Browser-only API key summaries for the connection review.
export function exampleKeys(empty: boolean) {
  const sampleKey = {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'Coding tools',
    limitAtomic: '10000',
    spentAtomic: '2000',
    settledAtomic: '2000',
    approvedAtomic: '0',
    reservedAtomic: '0',
    revoked: false,
    hint: 'x7Qp',
  };
  return empty
    ? []
    : [
        sampleKey,
        {
          ...sampleKey,
          id: '00000000-0000-4000-8000-000000000003',
          hint: 'k2Ms',
          name: 'Research',
          limitAtomic: '50000',
          spentAtomic: '0',
          settledAtomic: '0',
        },
        {
          ...sampleKey,
          id: '00000000-0000-4000-8000-000000000004',
          hint: 'Lw9d',
          name: 'Old laptop',
          limitAtomic: '20000',
          spentAtomic: '4000',
          settledAtomic: '4000',
          revoked: true,
        },
      ];
}

export function exampleRequests(
  keys: readonly { id: string; name: string; spentAtomic: string }[],
  now: number,
) {
  const examples = exampleKeys(false);
  const olderDays = 8;
  const recentTokens = 8200;
  const olderTokens = 15400;
  return keys.flatMap((key) => {
    const index = examples.findIndex((item) => item.id === key.id);
    if (index < 0 || key.spentAtomic === '0') return [];
    const recent = index === 0;
    return [
      {
        id: key.id,
        title: key.name,
        at:
          Math.floor(now) -
          (recent ? 1 : olderDays) * PREVIEW.dayMs +
          PREVIEW.minuteMs,
        source: 'API' as const,
        model: recent ? 'DeepSeek V4.1 Flash' : 'Qwen3 Coder 30B-A3B',
        tokens: recent ? recentTokens : olderTokens,
        chargeAtomic: key.spentAtomic,
      },
    ];
  });
}
