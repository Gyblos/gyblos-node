import { address, getAddressEncoder } from '@solana/kit';

const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null
    ? Reflect.get(value, name)
    : undefined;

export function cliE2eMatches(data: Buffer, filter: unknown) {
  const size = field(filter, 'dataSize');
  if (size !== undefined) return data.length === Number(size);
  const memcmp = field(filter, 'memcmp');
  const offset = Number(field(memcmp, 'offset'));
  const encoded = String(field(memcmp, 'bytes'));
  const wanted =
    field(memcmp, 'encoding') === 'base64'
      ? Buffer.from(encoded, 'base64')
      : Buffer.from(getAddressEncoder().encode(address(encoded)));
  return data.subarray(offset, offset + wanted.length).equals(wanted);
}

export function cliE2eSlice(data: Buffer, slice: unknown) {
  if (slice === undefined) return data;
  const offset = Number(field(slice, 'offset'));
  return data.subarray(offset, offset + Number(field(slice, 'length')));
}
