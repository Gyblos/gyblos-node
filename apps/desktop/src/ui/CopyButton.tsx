// Provides compact, explicit copy feedback without reading clipboard contents.
import { useEffect, useState } from 'react';

import {
  COPY_RESULT,
  writeClipboardText,
  type ClipboardWriter,
} from './clipboard';
import { TEXT_COPY_FEEDBACK_MS } from './constants';
import { Check, Copy, Warning } from './Icons';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button, IconButton } from './UI';

export function CopyIcon({
  label,
  copied,
  disabled,
  onClick,
}: {
  label: string;
  copied: boolean | null;
  disabled?: boolean;
  onClick(): void;
}) {
  const feedback = copied === null ? '' : copied ? 'Copied' : 'Could not copy';
  return (
    <IconButton
      label={label}
      title={feedback || label}
      disabled={disabled}
      onClick={onClick}
    >
      {copied === null ? (
        <Copy size={16} />
      ) : copied ? (
        <Check size={16} weight="bold" color="var(--pk-success)" />
      ) : (
        <Warning size={16} color="var(--pk-danger)" />
      )}
      <span className="sr-only" role="status">
        {feedback}
      </span>
    </IconButton>
  );
}

export function CopyAction({
  label,
  disabled = false,
  iconOnly = false,
  onCopy,
}: {
  label: string;
  iconOnly?: boolean;
  disabled?: boolean;
  onCopy: () => Promise<boolean>;
}) {
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = window.setTimeout(
      () => setCopied(null),
      TEXT_COPY_FEEDBACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    setCopying(true);
    setCopied(null);
    setCopied(await onCopy().catch(() => false));
    setCopying(false);
  }
  if (iconOnly)
    return (
      <CopyIcon
        label={label}
        copied={copied}
        disabled={disabled || copying}
        onClick={() => void copy()}
      />
    );
  return (
    <span className="ui-copy-action">
      <Button
        aria-label={label}
        disabled={disabled || copying}
        onClick={() => void copy()}
      >
        <Copy size={14} aria-hidden="true" />
        Copy
      </Button>
      {copied !== null && (
        <span className="ui-copy-feedback" role="status">
          {copied ? (
            <Tag tone={TONE.SUCCESS}>
              <Check size={12} aria-hidden="true" />
              Copied
            </Tag>
          ) : (
            <Tag tone={TONE.DANGER}>Could not copy</Tag>
          )}
        </span>
      )}
    </span>
  );
}

export function CopyButton({
  value,
  label,
  writeText,
}: {
  value: string;
  label: string;
  writeText?: ClipboardWriter['writeText'];
}) {
  return (
    <CopyAction
      label={label}
      onCopy={async () =>
        (await writeClipboardText(
          value,
          writeText ? { writeText } : navigator.clipboard,
        )) === COPY_RESULT.COPIED
      }
    />
  );
}
