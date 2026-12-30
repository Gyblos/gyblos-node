// Shared compact dialog: focus stays inside an open window and exits are retained by MotionPresence.
import { useEffect, useId, useRef, type ReactNode } from 'react';

import { MODAL_ORIGIN, type ModalOrigin } from './constants';
import { X } from './Icons';
import { createModalDismissal } from './modal-model';
import { useExiting } from './Motion';
import { IconButton } from './UI';

function openDialog(
  dialog: HTMLDialogElement | null,
  heading: HTMLHeadingElement | null,
  compact: boolean,
) {
  dialog?.showModal();
  const start = dialog?.querySelector<HTMLInputElement>(
    compact ? 'input' : 'input[data-focus]',
  );
  if (compact || start) start?.focus();
  else if (
    document.activeElement ===
    dialog?.querySelector(':scope > header .ui-icon-button')
  )
    heading?.focus();
}
export function Modal({
  title,
  description,
  children,
  close,
  compact = false,
  size,
  origin,
  lead,
}: {
  title: string;
  lead?: ReactNode;
  description?: string;
  children: ReactNode;
  close: () => void;
  compact?: boolean;
  size?: 'sm' | 'md' | 'lg';
  origin?: ModalOrigin;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const exiting = useExiting();
  const dismissal = useRef(createModalDismissal());
  useEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected)
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) opener.focus();
        });
    };
  }, []);
  useEffect(() => openDialog(ref.current, heading.current, compact), [compact]);
  return (
    <dialog
      className={compact ? 'modal compact-picker' : 'modal'}
      data-size={compact ? undefined : (size ?? 'md')}
      data-origin={origin ?? MODAL_ORIGIN.CENTER}
      ref={ref}
      aria-labelledby={titleId}
      inert={exiting}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onPointerDown={(event) => {
        dismissal.current.start(
          event,
          event.currentTarget.getBoundingClientRect(),
        );
      }}
      onPointerUp={(event) => {
        if (
          dismissal.current.end(
            event,
            event.currentTarget.getBoundingClientRect(),
          )
        )
          close();
      }}
      onPointerCancel={() => dismissal.current.cancel()}
    >
      <header>
        <div>
          <h2 id={titleId} ref={heading} tabIndex={-1}>
            {lead}
            {title}
          </h2>
          {description && <p>{description}</p>}
        </div>
        <IconButton label="Close dialog" onClick={close}>
          <X size={20} />
        </IconButton>
      </header>
      {children}
    </dialog>
  );
}
