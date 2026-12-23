import { fork, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

export type TurnAnswer = 'turn' | 'held' | 'releasing' | 'lost' | 'done';
export interface TurnOrder {
  path: string;
  attempts: number;
}

function start(links: boolean) {
  const child = fork(join(import.meta.dirname, 'process-lock-turns.ts'), {
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, LOCK_TEST_LINKS: links ? 'yes' : 'no' },
  });
  const answers: TurnAnswer[] = [];
  let wake = () => {};
  child.on('message', (value: TurnAnswer) => {
    answers.push(value);
    wake();
  });
  return {
    child,
    async next(): Promise<TurnAnswer> {
      while (!answers.length)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      return answers.shift()!;
    },
  };
}
type Contender = ReturnType<typeof start>;

function stop(child: ChildProcess) {
  return new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGKILL');
  });
}

const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
  return (seed >>> 8) / 2 ** 24;
};

export async function lockTurns(count: number, links = true) {
  const contenders = Array.from({ length: count }, () => start(links));
  return {
    async round(
      path: string,
      seed: number,
      options: { attempts: number; killAt?: number },
    ) {
      const pick = random(seed);
      const holders = new Set<Contender>();
      const waiting: Contender[] = [];
      let most = 0;
      let acquired = 0;
      let lost = 0;
      const settle = async (contender: Contender) => {
        for (;;) {
          const answer = await contender.next();
          if (answer === 'held') {
            holders.add(contender);
            acquired += 1;
            most = Math.max(most, holders.size);
          } else if (answer === 'releasing') holders.delete(contender);
          else if (answer === 'lost') lost += 1;
          else {
            if (answer === 'turn') waiting.push(contender);
            return;
          }
        }
      };
      const order: TurnOrder = { path, attempts: options.attempts };
      for (const contender of contenders) {
        contender.child.send(order);
        await settle(contender);
      }
      for (let turn = 0; waiting.length; turn += 1) {
        const contender = waiting[Math.floor(pick() * waiting.length)];
        if (!contender) break;
        waiting.splice(waiting.indexOf(contender), 1);
        if (turn === options.killAt) {
          holders.delete(contender);
          await stop(contender.child);
          contenders[contenders.indexOf(contender)] = start(links);
          continue;
        }
        contender.child.send(order);
        await settle(contender);
      }
      return { most, acquired, lost };
    },
    close: () => Promise.all(contenders.map(({ child }) => stop(child))),
  };
}
