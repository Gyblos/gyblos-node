import { useEffect, useMemo, useState } from 'react';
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
import { ACTION, createInteractions } from './interactions';

const choice = z.strictObject({
  enabled: z.boolean(),
  account: z.boolean(),
  allowed: z.boolean(),
});
type Preference = z.infer<typeof choice>;
export function usePrivacy(offered?: boolean, workspace?: string) {
  const client = useMemo(() => createInteractions(workspace), [workspace]);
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
      if (state.enabled && state.allowed && !blocked) {
        client.allow();
        client.action(workspace ? ACTION.DASHBOARD : ACTION.VISIT);
      } else client.withdraw();
    }
    void consoleClient(workspace)
      .call(PATHS.consent, choice, undefined, controller.signal)
      .then(update)
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    const channel =
      typeof BroadcastChannel === 'undefined'
        ? undefined
        : new BroadcastChannel(PATHS.consent);
    if (channel)
      channel.onmessage = () => {
        client.withdraw();
        controller.abort();
        set((old) => old && { ...old, enabled: false, account: false });
      };
    return () => {
      client.withdraw();
      controller.abort();
      channel?.close();
    };
  }, [client, offered, workspace, blocked]);
  async function change(enabled: boolean) {
    if (busy || !offered || (enabled && (blocked || !status?.allowed))) return;
    if (!enabled) client.withdraw();
    wait(true);
    try {
      const state = await consoleClient(workspace).call(PATHS.consent, choice, {
        enabled,
      });
      if (state.enabled) {
        client.allow();
        client.action(workspace ? ACTION.DASHBOARD : ACTION.VISIT);
      } else if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(PATHS.consent);
        channel.postMessage(false);
        channel.close();
      }
      set(state);
      fail(false);
    } catch {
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
              : 'Allow a 30-day browser cookie and share clicks, sign-ins, key activity, successful requests and credited orders for this account. No prompts, keys or answers. Turn off in Privacy to erase linked analytics.'}
        </FieldDescription>
        {status?.account && status.allowed && !status.enabled && !blocked && (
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
        {failed && (
          <span role="status">
            Could not verify your preference. Reload to check it.
          </span>
        )}
      </FieldContent>
    </Field>
  );
}
