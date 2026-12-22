const SCALE = 1_000_000n;
const DIGITS = 6;
const SHORT = 2;

export function usdcAmount(value: bigint, short = false) {
  const digits = String(value % SCALE).padStart(DIGITS, '0');
  const fraction = short
    ? digits.slice(0, SHORT)
    : digits.replace(/0+$/, '').padEnd(SHORT, '0');
  return `${value / SCALE}.${fraction}`;
}
