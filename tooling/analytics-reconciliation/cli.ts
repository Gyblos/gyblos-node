import { runAudit } from './command';

const result = await runAudit(
  process.argv.slice(2),
  process.stdin,
  Date.now(),
  fetch,
);
const output = result.code === 0 ? process.stdout : process.stderr;
output.write(result.output + '\n');
process.exitCode = result.code;
