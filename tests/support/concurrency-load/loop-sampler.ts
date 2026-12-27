import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const NANOSECONDS_PER_MILLISECOND = 1e6;
const RESOLUTION_MS = 10;

export interface LoopSample {
  at: number;
  rssBytes: number;
  maxMs: number;
}

export function sampleEventLoop(file: string, everyMs: number) {
  const delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  delay.enable();
  setInterval(() => {
    const sample: LoopSample = {
      at: performance.timeOrigin + performance.now(),
      rssBytes: process.memoryUsage().rss,
      maxMs: delay.max / NANOSECONDS_PER_MILLISECOND,
    };
    delay.reset();
    appendFileSync(file, JSON.stringify(sample) + '\n');
  }, everyMs).unref();
}

export async function loopSamples(file: string, from: number, to: number) {
  const text = await readFile(file, 'utf8');
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as LoopSample)
    .filter((sample) => sample.at >= from && sample.at <= to);
}
