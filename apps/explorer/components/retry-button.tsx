'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

import { Button } from './board/button';

export function RetryButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant="control"
      aria-busy={pending}
      onClick={() => startTransition(() => router.refresh())}
    >
      Try again
    </Button>
  );
}
