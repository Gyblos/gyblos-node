import { onShutdown } from '@gyblos/runtime';

import { ACCEPTANCE_CODES } from '../acceptance/constants';
import { AcceptanceError } from '../acceptance/errors';

export async function runAcceptanceCli<TOptions>(
  buildOptions: (signal: AbortSignal) => TOptions,
  run: (options: TOptions) => Promise<unknown>,
  dependencies: { write?: (value: string) => void } = {},
): Promise<number> {
  const write = dependencies.write ?? console.log;
  const controller = new AbortController();
  const dispose = onShutdown(() => controller.abort());
  try {
    write(JSON.stringify(await run(buildOptions(controller.signal))));
    return 0;
  } catch (error) {
    write(
      JSON.stringify({
        ok: false,
        code:
          error instanceof AcceptanceError
            ? error.code
            : ACCEPTANCE_CODES.FAILED,
      }),
    );
    return 1;
  } finally {
    dispose();
  }
}
