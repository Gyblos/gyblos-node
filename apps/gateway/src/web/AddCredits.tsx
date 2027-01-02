import { PlusSignIcon } from '@hugeicons/core-free-icons';

import { Icon } from './common';
import { buttonVariants } from './components/ui/button';
import { useInteractions } from './interactions';

export function AddCredits({ compact = false }: { compact?: boolean }) {
  const activity = useInteractions();
  return (
    <a
      href="#credits/add"
      aria-label="Add credits"
      className={buttonVariants(
        compact ? { size: 'sm', variant: 'outline' } : {},
      )}
      onClick={() => activity?.topup()}
    >
      <Icon icon={PlusSignIcon} data-icon="inline-start" />
      <span className={compact ? 'max-sm:hidden' : undefined}>Add credits</span>
    </a>
  );
}
