import { isMain } from '@gyblos/runtime';

export async function main(argv = process.argv.slice(2)): Promise<number> {
  return argv.length;
}

if (isMain(import.meta.url, process.argv[1])) process.exitCode = await main();
