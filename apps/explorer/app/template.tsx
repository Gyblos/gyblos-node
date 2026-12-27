import type { ReactNode } from 'react';

export default function Template({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 animate-[page-enter_200ms_var(--ease-data)_backwards]">
      {children}
    </div>
  );
}
