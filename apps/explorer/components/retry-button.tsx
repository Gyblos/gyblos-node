'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

import { Button } from './board/button';
import { RefreshMark } from './live-refresh';

export function RetryButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="control"
      aria-busy={pending}
      onClick={() => startTransition(() => router.refresh())}
    >
      <RefreshMark pending={pending} />
      Try again
    </Button>
  );
}
