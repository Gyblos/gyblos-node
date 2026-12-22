import { ArrowUpRight } from 'lucide-react';

import { CONTROL_BUTTON } from './board/button';
import { cx } from './board/cx';

export function SolanaLink({ href }: { href: string }) {
  return (
    <a href={href} className={cx(CONTROL_BUTTON, 'shrink-0')}>
      Solana Explorer
      <ArrowUpRight aria-hidden className="size-3.5" />
    </a>
  );
}
