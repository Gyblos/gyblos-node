import { parseArgs } from './cli';
import { runTask, verifyTask } from './run';
import { judgePayloads, scoreResults } from './score';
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
  if (args.command === 'judge') {
    for (const path of judgePayloads(args.results ?? '', args.out))
      console.log(path);
    return;
  }
  const task = loadTask(args.task ?? '');
  if (args.command === 'verify') verifyTask(task);
  else runTask(task, args);
}

main();
