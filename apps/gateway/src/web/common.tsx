import {
  ArrowUpRight01Icon,
  Cancel01Icon,
  Copy01Icon,
  Loading03Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { LIMITS } from '../constants';
import { BRAND, UI } from './constants';
import { consoleClient } from './data';

export const WorkspaceContext = createContext('');
export function useClient() {
  return consoleClient(useContext(WorkspaceContext));
}
export function Icon({
  icon,
  size = UI.normal,
}: {
  icon: IconSvgElement;
  size?: number;
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      size={size}
      strokeWidth={UI.stroke}
      aria-hidden="true"
    />
  );
}
export function Logo() {
  return <img className="wordmark" src={BRAND.logo} alt="Gyblos" />;
}
export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a href={href} rel="noreferrer noopener" target="_blank">
      {children}
      <Icon icon={ArrowUpRight01Icon} size={UI.small} />
    </a>
  );
}
export function Copy({
  text,
  label = 'Copy',
  compact = false,
}: {
  text: string;
  label?: string;
  compact?: boolean;
}) {
  const [state, set] = useState('');
  useEffect(() => {
    if (!state) return;
    const timer = window.setTimeout(() => set(''), UI.copyTimeout);
    return () => window.clearTimeout(timer);
  }, [state]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      set('Copied');
    } catch {
      set('Select and copy manually');
    }
  }
  return (
    <button
      type="button"
      className={compact ? 'icon-button copy' : 'secondary copy'}
      onClick={() => void copy()}
      aria-label={state || label}
      title={state || label}
    >
      <Icon
        size={UI.small}
        icon={state === 'Copied' ? Tick02Icon : Copy01Icon}
      />
      {!compact && (state || label)}
      {compact && state && (
        <span className="feedback" role="status">
          {state}
        </span>
      )}
    </button>
  );
}
export function Modal({
  title,
  children,
  dismiss,
  busy = false,
}: {
  title: string;
  children: ReactNode;
  dismiss: () => void;
  busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = dialog.current;
    current?.showModal();
    return () => current?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="modal-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) dismiss();
      }}
    >
      <div className="modal-head">
        <h2 id="modal-title">{title}</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close"
          onClick={dismiss}
          disabled={busy}
        >
          <Icon icon={Cancel01Icon} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Loading({ label }: { label: string }) {
  return (
    <span role="status" className="loading">
      <Icon icon={Loading03Icon} />
      {label}
    </span>
  );
}
export function Notice({ text }: { text: string }) {
  return text ? (
    <p className="alert" role="alert">
      {text}
    </p>
  ) : null;
}
export function amount(value: number | null) {
  return value === null ? '—' : value.toLocaleString('en-US');
}
export function duration(value: number | null) {
  if (value === null) return '—';
  return value < LIMITS.second
    ? value + ' ms'
    : (value / LIMITS.second).toFixed(UI.decimals) + ' s';
}
export function date(value: number | null, detail = false) {
  if (!value) return 'Never';
  return new Date(value).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(detail && {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }),
  });
}
