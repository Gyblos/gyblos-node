'use client';

import { useEffect, useState } from 'react';

import { Button } from './board/button';
import { cx } from './board/cx';
import { Icon } from './board/icon';
import { CopiedIcon, CopyIcon } from './icons';

const SHOWN_MS = 1200;

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Button
      variant="icon"
      aria-label={copied ? 'Copied' : `Copy ${label}`}
      onClick={() => void copy()}
      className={cx(
        '-my-1.5 align-middle',
        copied && 'text-money hover:text-money',
      )}
    >
      <Icon
        key={String(copied)}
        icon={copied ? CopiedIcon : CopyIcon}
        className="size-[13px] animate-[icon-swap_160ms_var(--ease-data)]"
      />
    </Button>
  );
}
