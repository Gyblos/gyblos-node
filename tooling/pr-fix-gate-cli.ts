import { fixGateRun } from './pr-fix-gate';

const result = fixGateRun(process.env);
for (const line of result.lines)
  if (result.exitCode === 0) console.log(line);
  else console.error(line);
process.exitCode = result.exitCode;
