'use client';

import { Button } from '../components/board/button';
import { SURFACE } from '../components/board/styles';

export default function ExplorerError({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-title-2-medium">This page did not load</h1>
      <div
        className={`${SURFACE.panel} mt-4 grid justify-items-start gap-4 p-5`}
      >
        <p className="text-sm text-muted">Source unavailable.</p>
        <Button type="button" variant="control" onClick={retry}>
          Try again
        </Button>
      </div>
    </main>
  );
}
