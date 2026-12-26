import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { withPreviewPage } from '../../lab/tools/desktop-preview/preview-render';
import {
  command,
  evaluate,
  writeProbe,
  type ProbeFiles,
} from './desktop-transcript-scroll-browser';
import type {
  BaselineResult,
  HideScenario,
  InterruptScenario,
  JumpPreparation,
  JumpStart,
  NormalResults,
  ReducedResults,
  ScrollMetrics,
  ScrollTraceEntry,
  SmoothScenario,
  TimedScrollSample,
  WheelMove,
  WheelScenario,
} from './desktop-transcript-scroll-case';

const PAGE_WIDTH = 900;
const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;
const PROBE_READY_MS = 5000;

async function runNormal(
  root: string,
  files: ProbeFiles,
): Promise<NormalResults> {
  return withPreviewPage(
    join(root, 'browser-normal'),
    pathToFileURL(files.page),
    PAGE_WIDTH,
    false,
    async (devtools, sessionId) => {
      let loaded = false;
      const read = <T>(expression: string) =>
        evaluate<T>(devtools, sessionId, expression);
      const send = (method: string, params: Record<string, unknown>) =>
        command(devtools, sessionId, method, params);
      async function waitProbe() {
        const deadline = Date.now() + PROBE_READY_MS;
        while (Date.now() < deadline) {
          try {
            if (await read<boolean>('Boolean(window.transcriptScrollProbe)'))
              return;
          } catch {}
          await delay(25);
        }
        throw new Error('transcript probe did not load');
      }
      async function freshPage() {
        if (!loaded) {
          loaded = true;
        } else {
          await send('Page.reload', { ignoreCache: true });
          await delay(50);
        }
        await waitProbe();
        await delay(900);
      }
      async function scrollWheel() {
        await send('Input.dispatchMouseEvent', {
          deltaX: 0,
          deltaY: -600,
          pointerType: 'mouse',
          type: 'mouseWheel',
          x: 450,
          y: 260,
        });
      }
      async function pageUp(type: string) {
        await send('Input.dispatchKeyEvent', {
          code: 'PageUp',
          key: 'PageUp',
          nativeVirtualKeyCode: 33,
          type,
          windowsVirtualKeyCode: 33,
        });
      }
      async function timedSamples(times: number[]) {
        const started = Date.now();
        const samples: TimedScrollSample[] = [];
        for (const time of times) {
          const wait = time - (Date.now() - started);
          if (wait > 0) await delay(wait);
          samples.push({
            elapsed: time,
            ...(await read<ScrollMetrics>(
              'window.transcriptScrollProbe.metrics()',
            )),
          });
        }
        return samples;
      }
      async function startJump() {
        const preparation = await read<JumpPreparation>(
          'window.transcriptScrollProbe.beginJump()',
        );
        await delay(250);
        const start = await read<JumpStart>(
          'window.transcriptScrollProbe.jump(true)',
        );
        return { preparation, start };
      }
      async function finishScenario(waitMs: number) {
        await delay(waitMs);
        const final = await read<ScrollMetrics>(
          'window.transcriptScrollProbe.metrics()',
        );
        const trace = await read<ScrollTraceEntry[]>(
          'window.transcriptScrollProbe.trace()',
        );
        return { final, trace };
      }

      await freshPage();
      const baseline = await read<BaselineResult>(
        'window.transcriptScrollProbe.baseline()',
      );

      await freshPage();
      const smoothStart = await startJump();
      const samples = await timedSamples([60, 150, 500, 1000, 1600, 2200]);
      let final: ScrollMetrics = samples.at(-1)!;
      const deadline = Date.now() + 4000;
      while (final.bottom - final.top > 1 && Date.now() < deadline) {
        await delay(100);
        final = await read<ScrollMetrics>(
          'window.transcriptScrollProbe.metrics()',
        );
      }
      const trace = await read<ScrollTraceEntry[]>(
        'window.transcriptScrollProbe.trace()',
      );
      const smooth = {
        ...smoothStart,
        final,
        samples,
        trace,
      };

      await freshPage();
      await startJump();
      await delay(250);
      const wheelInitial = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      const moves: WheelMove[] = [];
      for (let index = 0; index < 6; index += 1) {
        const before = await read<ScrollMetrics>(
          'window.transcriptScrollProbe.metrics()',
        );
        await scrollWheel();
        await delay(80);
        const after = await read<ScrollMetrics>(
          'window.transcriptScrollProbe.metrics()',
        );
        moves.push({ after: after.top, before: before.top });
      }
      const wheelRest = await finishScenario(900);
      const wheel = { initial: wheelInitial, moves, ...wheelRest };

      await freshPage();
      await read<void>('window.transcriptScrollProbe.focusScroller()');
      await startJump();
      await delay(250);
      const keyboardInitial = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      const keyboardBefore = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await pageUp('keyDown');
      await pageUp('keyUp');
      await delay(350);
      const keyboardAfter = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      const keyboardRest = await finishScenario(700);
      const keyboard = {
        after: keyboardAfter,
        before: keyboardBefore,
        initial: keyboardInitial,
        ...keyboardRest,
      };

      await freshPage();
      await startJump();
      await delay(250);
      const directInitial = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      const directBefore = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await read<void>(
        `window.transcriptScrollProbe.setScrollTop(${directBefore.top - 600})`,
      );
      await delay(150);
      const directAfter = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      const directRest = await finishScenario(700);
      const direct = {
        after: directAfter,
        before: directBefore,
        initial: directInitial,
        ...directRest,
      };

      await freshPage();
      await startJump();
      await delay(150);
      const hideInitial = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await read<void>('window.transcriptScrollProbe.setActive(false)');
      await delay(400);
      const hidden = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await read<void>('window.transcriptScrollProbe.setActive(true)');
      await delay(150);
      const shown = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await read<void>('window.transcriptScrollProbe.grow()');
      const hideRest = await finishScenario(500);
      const hide = { hidden, initial: hideInitial, shown, ...hideRest };

      return { baseline, direct, hide, keyboard, smooth, wheel };
    },
  );
}

async function runReduced(
  root: string,
  files: ProbeFiles,
): Promise<ReducedResults> {
  return withPreviewPage(
    join(root, 'browser-reduced'),
    pathToFileURL(files.page),
    PAGE_WIDTH,
    true,
    async (devtools, sessionId) => {
      const read = <T>(expression: string) =>
        evaluate<T>(devtools, sessionId, expression);
      const deadline = Date.now() + PROBE_READY_MS;
      for (;;) {
        try {
          if (await read<boolean>('Boolean(window.transcriptScrollProbe)'))
            break;
        } catch {}
        if (Date.now() >= deadline)
          throw new Error('transcript probe did not load');
        await delay(25);
      }
      await delay(900);
      const animation = await read<ReducedResults['animation']>(
        'window.transcriptScrollProbe.animation()',
      );
      const preparation = await read<JumpPreparation>(
        'window.transcriptScrollProbe.beginJump()',
      );
      await read<JumpStart>('window.transcriptScrollProbe.jump(false)');
      const zero = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await read<void>('window.transcriptScrollProbe.grow()');
      await delay(80);
      const corrected = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await delay(400);
      const final = await read<ScrollMetrics>(
        'window.transcriptScrollProbe.metrics()',
      );
      await command(devtools, sessionId, 'Page.navigate', {
        url: pathToFileURL(files.cascade).href,
      });
      const cascadeDeadline = Date.now() + PROBE_READY_MS;
      for (;;) {
        if (
          await read<boolean>(
            "document.querySelector('.chat-turn:last-child > .chat-answer') !== null",
          )
        )
          break;
        if (Date.now() >= cascadeDeadline)
          throw new Error('motion cascade probe did not load');
        await delay(25);
      }
      const cascadeAnimation = await read<BaselineResult['animation']>(`(() => {
        const user = document.querySelector('.chat-turn:last-child > .chat-user-message');
        const answer = document.querySelector('.chat-turn:last-child > .chat-answer');
        const userStyle = getComputedStyle(user);
        const answerStyle = getComputedStyle(answer);
        return {
          answerDelay: answerStyle.animationDelay,
          answerDuration: answerStyle.animationDuration,
          answerName: answerStyle.animationName,
          userDelay: userStyle.animationDelay,
          userDuration: userStyle.animationDuration,
          userName: userStyle.animationName,
        };
      })()`);
      return {
        animation,
        cascadeAnimation,
        corrected,
        final,
        preparation,
        zero,
      };
    },
  );
}

let normalPromise: Promise<NormalResults> | undefined;
let reducedPromise: Promise<ReducedResults> | undefined;

export async function normal() {
  normalPromise ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyblos-transcript-scroll-'));
    try {
      const files = await writeProbe(root);
      return await runNormal(root, files);
    } finally {
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: CLEANUP_RETRIES,
        retryDelay: CLEANUP_RETRY_MS,
      });
    }
  })().catch((error: unknown) => {
    normalPromise = undefined;
    throw error;
  });
  return normalPromise;
}

export async function reduced() {
  reducedPromise ??= (async () => {
    const root = await mkdtemp(
      join(tmpdir(), 'gyblos-transcript-scroll-reduced-'),
    );
    try {
      const files = await writeProbe(root);
      return await runReduced(root, files);
    } finally {
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: CLEANUP_RETRIES,
        retryDelay: CLEANUP_RETRY_MS,
      });
    }
  })().catch((error: unknown) => {
    reducedPromise = undefined;
    throw error;
  });
  return reducedPromise;
}
