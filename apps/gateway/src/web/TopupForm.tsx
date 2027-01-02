import { Wallet01Icon } from '@hugeicons/core-free-icons';
import { useRef, useState } from 'react';

import { CREDITS, METHODS, type Method } from '../constants';
import { Icon, Notice } from './common';
import { Button } from './components/ui/button';
import { DialogFooter } from './components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from './components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from './components/ui/input-group';
import { Spinner } from './components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group';
import { PAYMENT_NAMES } from './constants';
import { useInteractions } from './interactions';
import {
  cardHint,
  dollars,
  orderCents,
  topupMethod,
  type PaymentOrder,
} from './view';

function Methods({
  methods,
  current,
  select,
  disabled,
}: {
  methods: Method[];
  current: Method | undefined;
  select: (method: Method) => void;
  disabled: boolean;
}) {
  if (methods.length === 1 && current)
    return (
      <p className="flex items-center gap-2 text-sm">
        <Icon icon={Wallet01Icon} /> {PAYMENT_NAMES[current]}
      </p>
    );
  return (
    <Field data-disabled={disabled}>
      <FieldLabel id="method-label">Payment method</FieldLabel>
      <ToggleGroup
        aria-labelledby="method-label"
        disabled={disabled}
        value={current ? [current] : []}
        onValueChange={(values) => {
          const chosen = methods.find((method) => method === values[0]);
          if (chosen) select(chosen);
        }}
      >
        {methods.map((method) => (
          <ToggleGroupItem key={method} className="flex-1" value={method}>
            {PAYMENT_NAMES[method]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}
function AmountInput({
  text,
  change,
  busy,
  invalid,
  hint,
}: {
  text: string;
  change: (text: string) => void;
  busy: boolean;
  invalid: boolean;
  hint: string | null;
}) {
  return (
    <Field data-invalid={invalid} data-disabled={busy}>
      <FieldLabel htmlFor="topup-amount">Amount (USD)</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id="topup-amount"
          required
          autoFocus
          inputMode="decimal"
          autoComplete="off"
          placeholder="10.00"
          value={text}
          onChange={(event) => change(event.target.value)}
          aria-invalid={invalid}
          aria-describedby="amount-hint"
          disabled={busy}
        />
        <InputGroupAddon>
          <InputGroupText>$</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
      <FieldDescription id="amount-hint">
        Enter {dollars(CREDITS.minCents)} to {dollars(CREDITS.maxCents)} with up
        to two decimal places.
        {hint && ' ' + hint}
      </FieldDescription>
    </Field>
  );
}
export function TopupForm({
  methods,
  cardCents,
  busy,
  send,
  dismiss,
  error,
}: {
  methods: Method[];
  cardCents: number | null;
  busy: boolean;
  send: (value: PaymentOrder) => void;
  dismiss: () => void;
  error: string;
}) {
  const [amount, setAmount] = useState('');
  const [selected, select] = useState<Method>();
  const method = topupMethod(methods, selected);
  const activity = useInteractions();
  const previous = useRef<PaymentOrder>(undefined);
  const cents = orderCents(amount, method, cardCents, previous.current);
  function submit() {
    if (!method || !cents || busy) return;
    activity?.order(method, cents);
    const last = previous.current;
    if (!last || last.method !== method || last.cents !== cents)
      previous.current = { id: crypto.randomUUID(), method, cents };
    if (previous.current) send(previous.current);
  }
  return (
    <form
      className="grid min-w-0 gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FieldGroup>
        <Methods
          methods={methods}
          current={method}
          select={select}
          disabled={busy}
        />
        <AmountInput
          text={amount}
          change={setAmount}
          busy={busy}
          invalid={!!amount && cents === null}
          hint={method === METHODS.CARD ? cardHint(cardCents) : null}
        />
      </FieldGroup>
      <Notice text={error} />
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={dismiss}
        >
          Cancel
        </Button>
        <Button disabled={busy || !method || !cents} type="submit">
          {busy && <Spinner data-icon="inline-start" />}Continue
        </Button>
      </DialogFooter>
    </form>
  );
}
