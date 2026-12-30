import { seen, sleep, until } from './desktop-money-host';

const QUIET_MS = 100;

export async function firstReadsEnd() {
  await until(() => seen.scans > 0);
  let before: number;
  do {
    before = seen.lists + seen.sols;
    await sleep(QUIET_MS);
  } while (seen.lists + seen.sols !== before);
}
