'use client';

import type { ReactNode, Ref } from 'react';
import {
  Label as AriaLabel,
  type LabelProps as AriaLabelProps,
} from 'react-aria-components';

import { cx } from '../../../utils/cx';

export interface LabelProps extends AriaLabelProps {
  children: ReactNode;
  isRequired?: boolean;

  isInvalid?: boolean;

  ref?: Ref<HTMLLabelElement>;
}

export function Label({
  isRequired = false,
  isInvalid: _isInvalid,
  className,
  children,
  ...props
}: LabelProps) {
  void _isInvalid;
  return (
    <AriaLabel
      data-label="true"
      {...props}
      className={cx(
        'flex cursor-default items-center gap-0.5',
        'text-body-medium text-text-primary',
        className,
      )}
    >
      {children}
      {isRequired && (
        <span
          aria-hidden="true"
          className="text-body-medium text-text-error-primary"
        >
          *
        </span>
      )}
    </AriaLabel>
  );
}
