'use client';

import { CircleHelp } from 'lucide-react';
import { useState } from 'react';
import { Focusable } from 'react-aria-components';

import { HELP_TRIGGER } from '../lib/constants';
import { Button } from './board/button';
import { Tooltip, TooltipTrigger } from './board/tooltip';

export function SectionHelp({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipTrigger {...HELP_TRIGGER} isOpen={open} onOpenChange={setOpen}>
      <Focusable>
        <Button
          variant="help"
          type="button"
          aria-label={`What ${title} shows`}
          onClick={() => setOpen((isOpen) => !isOpen)}
        >
          <CircleHelp aria-hidden className="size-4" />
        </Button>
      </Focusable>
      <Tooltip size="md" placement="bottom" className="max-w-sm">
        {text}
      </Tooltip>
    </TooltipTrigger>
  );
}
