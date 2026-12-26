import { DESKTOP_X402 } from './x402/constants';

export function x402Id(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= DESKTOP_X402.MAX_ID &&
    /^[a-zA-Z0-9-]+$/.test(value)
  );
}
