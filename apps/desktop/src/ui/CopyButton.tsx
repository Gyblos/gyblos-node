// Provides compact, explicit copy feedback without reading clipboard contents.
import { Check, Copy } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

import {
  COPY_RESULT,
  writeClipboardText,
  type ClipboardWriter,
  type CopyResult,
} from './clipboard';
import {
  COPY_VARIANT,
  TEXT_COPY_FEEDBACK_MS,
  type CopyVariant,
} from './constants';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button, IconButton } from './UI';

function TextCopyAction({
  label,
  copying,
  result,
  onCopy,
}: {
  label: string;
  copying: boolean;
  result: CopyResult | null;
  onCopy(): void;
}) {
  const copied = result === COPY_RESULT.COPIED;
  const failed = result === COPY_RESULT.UNAVAILABLE;
  return (
    <span className="ui-copy-action">
      <Button aria-label={label} disabled={copying} onClick={onCopy}>
        <Copy size={14} aria-hidden="true" />
        Copy
      </Button>
      {copied && (
        <span className="ui-copy-feedback" role="status">
          <Tag tone={TONE.SUCCESS}>
            <Check size={12} aria-hidden="true" />
            Copied
          </Tag>
        </span>
      )}
      {failed && (
        <span className="ui-copy-feedback" role="status">
          <Tag tone={TONE.DANGER}>Could not copy</Tag>
        </span>
      )}
    </span>
  );
}

export function CopyButton({
  value,
  label,
  writeText,
  variant = COPY_VARIANT.ICON,
}: {
  value: string;
  label: string;
  writeText?: ClipboardWriter['writeText'];
  variant?: CopyVariant;
}) {
  const [copying, setCopying] = useState(false);
  const [result, setResult] = useState<CopyResult | null>(null);
  useEffect(() => {
    if (variant !== COPY_VARIANT.TEXT || result === null) return;
    const timer = window.setTimeout(
      () => setResult(null),
      TEXT_COPY_FEEDBACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [result, variant]);
  async function copy() {
    if (copying) return;
    setCopying(true);
    setResult(null);
    const outcome = await writeClipboardText(
      value,
      writeText ? { writeText } : navigator.clipboard,
    );
    setResult(outcome);
    setCopying(false);
  }
  const copied = result === COPY_RESULT.COPIED;
  const failed = result === COPY_RESULT.UNAVAILABLE;
  if (variant === COPY_VARIANT.TEXT)
    return (
      <TextCopyAction
        label={label}
        copying={copying}
        result={result}
        onCopy={() => void copy()}
      />
    );
  return (
    <span className="ui-copy-action">
      <IconButton
        label={label}
        title={copied ? 'Copied' : label}
        disabled={copying}
        onClick={() => void copy()}
      >
        {copied ? <Check size={16} /> : <Copy size={16} />}
      </IconButton>
      <span
        role="status"
        className={failed ? 'ui-copy-error' : 'visually-hidden'}
      >
        {copied
          ? 'Copied'
          : failed
            ? 'Could not copy. Select the text and copy it.'
            : ''}
      </span>
    </span>
  );
}
