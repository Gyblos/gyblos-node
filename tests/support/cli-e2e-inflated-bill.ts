import * as honest from '@gyblos/node/declared-usage';

export * from '@gyblos/node/declared-usage';

export function boundDeclaredUsage(
  ...args: Parameters<typeof honest.boundDeclaredUsage>
) {
  const bill = honest.boundDeclaredUsage(...args);
  return bill && { ...bill, outputTokens: args[1].usage.outputTokens };
}
