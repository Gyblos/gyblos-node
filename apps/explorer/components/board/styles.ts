export const SURFACE = {
  card: 'rounded-lg bg-panel',
  panel: 'rounded-lg bg-panel',
  // A tile or track inside a card: one tone lighter than the card.
  inset: 'bg-raised',
  control:
    'h-8 rounded-md border border-line bg-panel sm:pointer-fine:h-9 transition-colors hover:border-dim',
  focus: 'outline-none focus-visible:ring-2 focus-visible:ring-signal',
} as const;
