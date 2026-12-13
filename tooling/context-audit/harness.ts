import { parseArgs } from './cli';
import { collectVerdicts, judgePayloads, scoreResults } from './judge';
import { gradeTask, runTask, setupTask, verifyTask } from './run';
import { loadTask, taskIds } from './tasks';

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'tasks') {
    for (const id of taskIds()) {
      const task = loadTask(id);
      console.log(`${task.id}\tbase ${task.base}\t${task.hiddenTest}`);
    }
    return;
  }
  if (args.command === 'score') {
    console.log(JSON.stringify(scoreResults(args.results ?? ''), null, 2));
    return;
  }
  if (args.command === 'verdicts') {
    console.log(
      JSON.stringify(
        collectVerdicts(args.results ?? '', args.verdicts, args.out),
        null,
        2,
      ),
    );
    return;
  }
  if (args.command === 'judge') {
    const seed = Number(process.env.CONTEXT_AUDIT_SEED ?? '1');
    for (const row of judgePayloads(args.results ?? '', args.out ?? '', seed))
      console.log(`${row.file} <= ${row.source}`);
    return;
  }
  const task = loadTask(args.task ?? '');
  if (args.command === 'verify') verifyTask(task);
  else if (args.command === 'setup') setupTask(task, args);
  else if (args.command === 'grade') gradeTask(task, args);
  else runTask(task, args);
}

main();
