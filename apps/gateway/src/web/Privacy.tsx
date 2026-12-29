import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod/mini';

import { PATHS } from '../constants';
import { Button } from './components/ui/button';
import { Checkbox } from './components/ui/checkbox';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from './components/ui/field';
import { consoleClient } from './data';
import { ACTION, createInteractions, withdrawalChannel } from './interactions';

const choice = z.strictObject({
  enabled: z.boolean(),
  account: z.boolean(),
  revision: z.optional(z.string()),
  allowed: z.boolean(),
});
type Preference = z.infer<typeof choice>;
type Tab = {
  signal: AbortSignal;
  channel: ReturnType<typeof withdrawalChannel>;
};
function saveChoice(
  enabled: boolean,
  signal: AbortSignal,
  workspace?: string,
  status?: Preference,
) {
  const input =
    enabled && workspace
      ? status?.account
        ? { enabled, revision: status.revision }
        : { enabled, account: true }
      : !enabled && !workspace
        ? { enabled, revision: status?.revision }
        : { enabled };
  return consoleClient(workspace).call(PATHS.consent, choice, input, signal);
}
export function usePrivacy(offered?: boolean, workspace?: string) {
  const client = useMemo(() => createInteractions(workspace), [workspace]);
  const active = useRef<Tab>(undefined);
  const [status, set] = useState<Preference>();
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const blocked =
    typeof navigator !== 'undefined' &&
    Reflect.get(navigator, 'globalPrivacyControl') === true;
  useEffect(() => {
    if (!offered) return;
    const controller = new AbortController();
    function update(state: Preference) {
      if (controller.signal.aborted) return;
      set(state);
      fail(false);
      if (state.enabled && state.allowed && !blocked) {
        client.allow(state.revision);
        client.action(workspace ? ACTION.DASHBOARD : ACTION.VISIT);
      } else if (!blocked && state.allowed) client.pause();
      else client.withdraw();
    }
    void consoleClient(workspace)
      .call(PATHS.consent, choice, undefined, controller.signal)
      .then(update)
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    const channel = withdrawalChannel(() => {
      client.withdraw();
      controller.abort();
      set(undefined);
      fail(true);
    });
    active.current = { signal: controller.signal, channel };
    return () => {
      client.withdraw();
      controller.abort();
      channel?.close();
    };
  }, [client, offered, workspace, blocked]);
  async function change(enabled: boolean) {
    const tab = active.current;
    if (
      !tab ||
      tab.signal.aborted ||
      busy ||
      !offered ||
      (enabled && (blocked || !status?.allowed))
    )
      return;
    const { signal, channel } = tab;
    if (!enabled) client.withdraw();
    wait(true);
    try {
      const state = await saveChoice(enabled, signal, workspace, status);
      if (signal.aborted) return;
      if (state.enabled) {
        client.allow(state.revision);
        client.action(workspace ? ACTION.DASHBOARD : ACTION.VISIT);
      } else channel?.notify();
      set(state);
      fail(false);
    } catch {
      if (signal.aborted) return;
      client.withdraw();
      fail(true);
    } finally {
      wait(false);
    }
  }
  return { client, status, busy, failed, blocked, change };
}
export type Preferences = ReturnType<typeof usePrivacy>;
export function PrivacyChoice({ value }: { value: Preferences }) {
  const { status, blocked, failed, busy, change } = value;
  if (failed)
    return (
      <FieldDescription role="status">
        Could not verify your analytics preference. Reload to check it.
      </FieldDescription>
    );
  const enabled = !!(status?.enabled || status?.account);
  return (
    <Field orientation="horizontal" className="mt-4 items-start">
      <Checkbox
        id="share-analytics"
        checked={enabled}
        disabled={busy || !status || (!enabled && (blocked || !status.allowed))}
        onCheckedChange={(next) => void change(next)}
        aria-describedby="share-description"
      />
      <FieldContent>
        <FieldLabel htmlFor="share-analytics">
          Share optional product analytics
        </FieldLabel>
        <FieldDescription id="share-description">
          {blocked
            ? 'Your browser blocks optional activity on this device.'
            : status && !status.allowed
              ? 'Collection is paused or unavailable for this account. You can still withdraw consent.'
              : 'Allow a 30-day cookie and share landing referrals, clicks, sign-ins, provider setup, key activity, request outcomes, Playground timings, model usage and checkout activity. Gyblos may privately match your GitHub account to welcome credit usage to measure conversion. No prompts, keys or answers. Turn off in Privacy to erase linked analytics.'}
        </FieldDescription>
        {status?.account &&
          status.revision &&
          status.allowed &&
          !status.enabled &&
          !blocked && (
            <Button
              type="button"
              size="sm"
              variant="link"
              disabled={busy}
              onClick={() => void change(true)}
            >
              Also share clicks on this browser
            </Button>
          )}
      </FieldContent>
    </Field>
  );
}
