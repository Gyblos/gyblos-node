const PHRASES: readonly [string, string][] = [
  ['In open channels · USDC', 'USDC in open channels'],
  ['New limit · USDC', 'New limit in USDC'],
  ['Spending limit · USDC', 'Spending limit in USDC'],
  [' · USDC', ' USDC'],
  ['Add funds · ', 'Add funds on '],
  ['Recover funds · ', 'Recover funds on '],
  ['Remaining · chat', 'Remaining in chat'],
  ['Plugins · coming soon', 'Plugins are coming soon'],
  [' · Keep', '. Keep'],
  [' · Availability', '. Availability'],
  [' · Live', '. Live'],
  [' · Enable', '. Enable'],
  [' · See', '. See'],
  [' · Tool', '. Tool'],
  [' · Add', '. Add'],
  ['answer · the rest', 'answer. The rest'],
  [' · Expires', ', expires'],
  [' · Key file', ', key file'],
  [' · Managed', ', managed'],
  ["'Managed in Settings'].join(' · ')", "'Managed in Settings'].join('. ')"],
  ["content: '·';\n  margin-right: 8px;", 'content: none;'],
];

export function withoutMiddleDots(source: string) {
  if (!source.includes('·')) return source;
  return PHRASES.reduce((text, [from, to]) => text.replaceAll(from, to), source)
    .replaceAll(' · ', ', ')
    .replaceAll(/ ·(?=\{' '\}|\s)/g, ',')
    .replaceAll(/· /g, ', ');
}

export function plainRenderer(
  source: string,
  branded: string | null | undefined,
  inRenderer: boolean,
) {
  const text = branded ?? source;
  const plain = inRenderer ? withoutMiddleDots(text) : text;
  return plain === source ? branded : plain;
}
