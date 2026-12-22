'use client';

import { Button } from '../components/board/button';
import { SURFACE } from '../components/board/styles';
import { WRAP } from '../components/page-frame';

export default function ExplorerError({ retry }: { retry: () => void }) {
  return (
    <main id="main-content" className={`${WRAP} py-16`}>
      <h1 className="text-xl font-medium">This page did not load</h1>
      <div
        className={`${SURFACE.panel} mt-4 flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-muted`}
      >
        <p>Source unavailable.</p>
        <Button variant="control" onClick={retry}>
          Try again
        </Button>
      </div>
    </main>
  );
}
