import { PlusSignIcon } from '@hugeicons/core-free-icons';
import { cn } from 'cn';

import { Icon } from './common';
import { buttonVariants } from './components/ui/button';
import { useInteractions } from './interactions';

export function AddCredits({
  compact = false,
  opened,
}: {
  compact?: boolean;
  opened?: () => void;
}) {
  const activity = useInteractions();
  return (
    <a
      href="#credits/add"
      aria-label="Add credits"
      className={cn(
        buttonVariants(compact ? { size: 'sm', variant: 'outline' } : {}),
      )}
      onClick={() => {
        activity?.topup();
        opened?.();
      }}
    >
      <Icon icon={PlusSignIcon} data-icon="inline-start" />
      <span
        className={compact ? 'max-sm:in-data-[slot=top-bar]:hidden' : undefined}
      >
        Add credits
      </span>
    </a>
  );
}
