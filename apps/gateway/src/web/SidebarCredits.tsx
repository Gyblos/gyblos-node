import { GiftIcon } from '@hugeicons/core-free-icons';

import { canClaim } from './access';
import { AddCredits } from './AddCredits';
import { Icon } from './common';
import { useSidebar } from './components/ui/sidebar';
import type { Trial } from './data';
import { creditAmount, creditLines } from './view';

export function SidebarCredits({
  credit,
  enabled,
  available,
}: {
  credit?: Trial;
  enabled: boolean;
  available?: number;
}) {
  const { setOpenMobile } = useSidebar();
  const close = () => setOpenMobile(false);
  const lines = creditLines({ welcome: credit, enabled, available });
  const claim = canClaim(credit);
  if (!lines.length && !claim) return null;
  return (
    <section
      aria-label="Your credits"
      className="grid gap-2.5 rounded-lg border bg-background p-3 text-[13px] group-data-[collapsible=icon]:hidden"
    >
      {lines.map(({ label, href, micros }) => (
        <a
          key={label}
          href={href}
          onClick={close}
          className="flex items-baseline justify-between gap-2 hover:text-primary"
        >
          {label}
          <strong className="text-foreground tabular-nums">
            {micros === undefined ? '—' : creditAmount(micros)}
          </strong>
        </a>
      ))}
      {claim && (
        <a
          href="#providers"
          onClick={close}
          className="flex items-center gap-2 font-medium text-primary hover:underline"
        >
          <Icon icon={GiftIcon} />
          Claim welcome credit
        </a>
      )}
      {enabled && <AddCredits compact opened={close} />}
    </section>
  );
}
