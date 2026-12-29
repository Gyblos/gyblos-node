import {
  AlertCircleIcon,
  ArrowUpRight01Icon,
  Copy01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';

import { LIMITS } from '../constants';
import { Alert, AlertDescription } from './components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './components/ui/alert-dialog';
import { Button } from './components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './components/ui/dialog';
import { Spinner } from './components/ui/spinner';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from './components/ui/tooltip';
import { BRAND, UI } from './constants';
import { consoleClient } from './data';
import { ACTION, useInteractions } from './interactions';

export const WorkspaceContext = createContext('');
export function useClient() {
  return consoleClient(useContext(WorkspaceContext));
}
export function Icon({
  icon,
  size = UI.normal,
  ...props
}: {
  icon: IconSvgElement;
  size?: number;
  'data-icon'?: 'inline-start' | 'inline-end';
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      size={size}
      strokeWidth={UI.stroke}
      aria-hidden="true"
      {...props}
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

export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {children}
    </header>
  );
}

export function IconAction({
  label,
  icon,
  onClick,
  disabled,
  variant = 'quiet',
  pending = false,
}: {
  label: string;
  icon: IconSvgElement;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'quiet' | 'code' | 'ghost';
  pending?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant={variant}
            aria-label={label}
            onClick={onClick}
            disabled={disabled || pending}
          />
        }
      >
        {pending ? <Spinner /> : <Icon icon={icon} />}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function KeyCopy({ secret }: { secret: string }) {
  const activity = useInteractions();
  return (
    <Copy
      text={secret}
      label="Copy key"
      onCopied={() => activity?.action(ACTION.KEY)}
    />
  );
}
export function BaseCopy({ origin }: { origin: string }) {
  const activity = useInteractions();
  return (
    <Copy
      text={origin + '/v1'}
      label="Copy URL"
      onCopied={() => activity?.action(ACTION.BASE)}
    />
  );
}
export function Copy({
  onCopied,
  text,
  label = 'Copy',
  compact = false,
  code = false,
}: {
  text: string;
  label?: string;
  compact?: boolean;
  code?: boolean;
  onCopied?: () => void;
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
      onCopied?.();
    } catch {
      set('Select and copy manually');
    }
  }

  const icon = state === 'Copied' ? Tick02Icon : Copy01Icon;
  const name = state || label;
  if (compact)
    return (
      <span className="inline-flex shrink-0 items-center gap-1">
        {state && (
          <span className="text-xs" role="status">
            {state}
          </span>
        )}
        <IconAction
          label={name}
          icon={icon}
          onClick={() => void copy()}
          variant={code ? 'code' : 'quiet'}
        />
      </span>
    );
  return (
    <Button variant="outline" type="button" onClick={() => void copy()}>
      <Icon icon={icon} data-icon="inline-start" />
      <span aria-live="polite">{name}</span>
    </Button>
  );
}

export function Snippet({
  label,
  text,
  onCopied,
}: {
  label: string;
  text: string;
  onCopied?: () => void;
}) {
  return (
    <div className="min-w-0 overflow-hidden rounded-lg bg-code text-code-foreground">
      <div className="flex min-h-10 items-center justify-between gap-3 border-b border-code-foreground/15 px-4 text-xs font-medium">
        {label}
        <Copy
          onCopied={onCopied}
          compact
          code
          text={text}
          label="Copy example"
        />
      </div>
      <pre
        tabIndex={0}
        className="max-h-[42dvh] overflow-auto p-4 text-[12px] leading-relaxed"
      >
        <code>{text}</code>
      </pre>
    </div>
  );
}

export function Modal({
  title,
  description,
  children,
  dismiss,
  busy = false,
  wide = false,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  dismiss: () => void;
  busy?: boolean;
  wide?: boolean;
}) {
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) dismiss();
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        className={wide ? 'sm:max-w-2xl' : undefined}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function Confirmation({
  title,
  children,
  dismiss,
  action,
  confirm,
  cancel = 'Cancel',
  danger = false,
  busy = false,
  error = '',
}: {
  title: string;
  children: ReactNode;
  dismiss: () => void;
  action: string;
  confirm: () => void;
  cancel?: string;
  danger?: boolean;
  busy?: boolean;
  error?: string;
}) {
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) dismiss();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription render={<div className="grid gap-3" />}>
            {children}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Notice text={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancel}</AlertDialogCancel>
          <AlertDialogAction
            variant={danger ? 'destructive' : 'default'}
            disabled={busy}
            onClick={confirm}
          >
            {busy && <Spinner data-icon="inline-start" />}
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-[13px]">
      <Spinner aria-hidden="true" />
      {label}
    </span>
  );
}
export function Notice({ text }: { text: string }) {
  return text ? (
    <Alert variant="destructive">
      <Icon icon={AlertCircleIcon} />
      <AlertDescription>{text}</AlertDescription>
    </Alert>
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
