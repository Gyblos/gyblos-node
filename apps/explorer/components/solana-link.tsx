import { CONTROL_BUTTON } from './board/button';
import { cx } from './board/cx';
import { Icon } from './board/icon';
import { ExternalIcon } from './icons';

export function SolanaLink({ href }: { href: string }) {
  return (
    <a href={href} className={cx(CONTROL_BUTTON, 'shrink-0')}>
      Solana Explorer
      <Icon icon={ExternalIcon} className="size-3.5" />
    </a>
  );
}
