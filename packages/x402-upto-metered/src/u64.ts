import { UPTO_U64_MAX } from './constants';

export const isUptoU64 = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,19})$/.test(value) &&
  BigInt(value) <= UPTO_U64_MAX;
