import { homedir, hostname as machineName, userInfo } from 'node:os';

import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import type { ToolCall, ToolChatMessage } from '@gyblos/protocol/tools';

import { PERSONAL_MASK, PERSONAL_PLACEHOLDERS } from './constants';
import type { ChatExecutors, ChatResult, FreeChatExecutor } from './free-sse';

export interface PersonalIdentity {
  home: string;
  user: string;
  host: string;
}

export interface PersonalStream {
  next(fragment: string): string;
  flush(): string;
}

export interface PersonalMask {
  sent(input: FreeExecutionBuildInput): FreeExecutionBuildInput;
  shown(text: string): string;
  shownCalls(calls: readonly ToolCall[]): ToolCall[];
  stream(): PersonalStream;
}

interface Replacement {
  readonly match: RegExp;
  readonly text: string;
}

interface PathPattern {
  readonly pattern: string;
  readonly text: string;
}

interface NameRules {
  readonly plain?: Replacement;
  readonly back?: Replacement;
}

interface Rules {
  readonly home: readonly Replacement[];
  readonly back: readonly Replacement[];
  readonly host: NameRules;
  readonly user: NameRules;
  readonly placeholders: readonly string[];
  readonly paths: readonly string[];
  readonly guards: readonly string[];
}

const DRIVE = /^[A-Za-z]:[\\/]/u;
const PATH_SPECIALS = /[.*+?^${}()|[\]\\]/gu;
const SEGMENT_TAIL = '[/\\\\\\s"\'`)\\]},;:]';

const escapePattern = (text: string) => text.replace(PATH_SPECIALS, '\\$&');
const escaped = (text: string) => text.replaceAll('\\', '\\\\');
const slashed = (text: string) => text.replaceAll('\\', '/');
const unique = <Item>(items: readonly Item[]) => [...new Set(items)];

function replacement(match: RegExp, text: string): Replacement {
  return { match, text };
}

function literal(pattern: string, text: string): Replacement {
  return replacement(new RegExp(escapePattern(pattern), 'giu'), text);
}

function segment(name: string): RegExp {
  return new RegExp(
    `(?<=[/\\\\])${escapePattern(name)}(?=${SEGMENT_TAIL}|$)`,
    'giu',
  );
}

function token(name: string): RegExp {
  return new RegExp(
    `(?<![A-Za-z0-9.-])${escapePattern(name)}(?![A-Za-z0-9.-])`,
    'giu',
  );
}

function pathPatterns(from: string, to: string): PathPattern[] {
  return unique([from, slashed(from)]).map((pattern) => ({
    pattern,
    text: pattern.includes('\\') ? to : slashed(to),
  }));
}

function nameReplacements(pairs: readonly PathPattern[]): Replacement[] {
  return pairs.flatMap(({ pattern, text }) => [
    literal(pattern, text),
    literal(escaped(pattern), escaped(text)),
  ]);
}

function literalForms(pairs: readonly PathPattern[]): string[] {
  return unique(pairs.flatMap(({ pattern }) => [pattern, escaped(pattern)]));
}

function ordered(replacements: readonly Replacement[]): Replacement[] {
  const seen = new Set<string>();
  return replacements
    .filter(({ match }) => {
      if (seen.has(match.source)) return false;
      seen.add(match.source);
      return true;
    })
    .sort(
      (left, right) => right.match.source.length - left.match.source.length,
    );
}

function hostRules(host: string, placeholder: string): NameRules {
  const label = host.split('.')[0] ?? '';
  const names = unique([host, label]).filter(
    (name) =>
      name.length >= PERSONAL_MASK.minHostCharacters &&
      PERSONAL_MASK.hostShape.test(name),
  );
  if (!names.length) return {};
  const match = new RegExp(
    `(?<![A-Za-z0-9.-])(?:${names.map(escapePattern).join('|')})(?![A-Za-z0-9.-])`,
    'giu',
  );
  return {
    plain: replacement(match, placeholder),
    back: replacement(token(placeholder), host),
  };
}

function userRules(user: string, placeholder: string): NameRules {
  if (user.length === 0) return {};
  return {
    plain: replacement(segment(user), placeholder),
    back: replacement(segment(placeholder), user),
  };
}

const withoutTrailingSeparator = (folder: string) =>
  folder.replace(/[/\\]+$/u, '');

function identityRules(identity: PersonalIdentity): Rules {
  const real = withoutTrailingSeparator(identity.home);
  const placeholder = DRIVE.test(real)
    ? PERSONAL_PLACEHOLDERS.WINDOWS_HOME
    : PERSONAL_PLACEHOLDERS.POSIX_HOME;
  const forward =
    real.length >= PERSONAL_MASK.minHomeCharacters
      ? pathPatterns(real, placeholder)
      : [];
  const reversed = forward.length ? pathPatterns(placeholder, real) : [];
  const home = nameReplacements(forward);
  const back = nameReplacements(reversed);
  const host = hostRules(identity.host, PERSONAL_PLACEHOLDERS.HOST);
  const user = userRules(identity.user, PERSONAL_PLACEHOLDERS.USER);
  const placeholders = literalForms(reversed);
  return {
    home: ordered(home),
    back: ordered(back),
    host,
    user,
    placeholders,
    paths: literalForms(forward),
    guards: unique([
      ...placeholders,
      ...literalForms(forward),
      ...(user.plain
        ? [`/${PERSONAL_PLACEHOLDERS.USER}`, `\\${PERSONAL_PLACEHOLDERS.USER}`]
        : []),
      ...(host.plain ? [PERSONAL_PLACEHOLDERS.HOST] : []),
    ]),
  };
}

function replaced(text: string, replacements: readonly Replacement[]): string {
  return replacements.reduce(
    (result, { match, text: value }) => result.replace(match, () => value),
    text,
  );
}

function outside(
  text: string,
  paths: readonly string[],
  apply: (part: string) => string,
): string {
  if (!paths.length) return apply(text);
  const pattern = new RegExp(`(${paths.map(escapePattern).join('|')})`, 'giu');
  return text
    .split(pattern)
    .map((part, index) => (index % 2 === 1 ? part : apply(part)))
    .join('');
}

function sentText(text: string, rules: Rules): string {
  const { plain: user } = rules.user;
  const { plain: host } = rules.host;
  if (!user && !host) return replaced(text, rules.home);
  return outside(replaced(text, rules.home), rules.placeholders, (part) => {
    const named = user ? part.replace(user.match, () => user.text) : part;
    return host ? named.replace(host.match, () => host.text) : named;
  });
}

function shownText(text: string, rules: Rules): string {
  const { back: user } = rules.user;
  const { back: host } = rules.host;
  if (!user && !host) return replaced(text, rules.back);
  return outside(replaced(text, rules.back), rules.paths, (part) => {
    const named = user ? part.replace(user.match, () => user.text) : part;
    return host ? named.replace(host.match, () => host.text) : named;
  });
}

function settlingTail(text: string, guards: readonly string[]): number {
  let hold = 0;
  for (const guard of guards)
    if (text.endsWith(guard)) hold = Math.max(hold, guard.length);
  return hold;
}

function insideGuard(
  lower: string,
  guards: readonly string[],
  cut: number,
): number {
  for (const guard of guards) {
    const start = lower.lastIndexOf(guard, cut - 1);
    if (start >= 0 && start < cut && start + guard.length > cut) return start;
  }
  return -1;
}

function straddled(
  lower: string,
  guards: readonly string[],
  hold: number,
): number {
  let cut = lower.length - hold;
  for (let pass = 0; pass <= lower.length && cut > 0; pass += 1) {
    const start = insideGuard(lower, guards, cut);
    if (start < 0) break;
    cut = start;
  }
  return lower.length - cut;
}

function heldLength(text: string, guards: readonly string[]): number {
  if (!guards.length) return 0;
  const lower = text.toLowerCase();
  const lowered = guards.map((guard) => guard.toLowerCase());
  const longest = Math.max(...lowered.map((guard) => guard.length));
  let hold = 0;
  for (let length = Math.min(text.length, longest); length > 0; length -= 1) {
    const tail = lower.slice(lower.length - length);
    if (lowered.some((guard) => guard.startsWith(tail))) {
      hold = length;
      break;
    }
  }
  const settled =
    hold + settlingTail(lower.slice(0, lower.length - hold), lowered);
  return straddled(lower, lowered, settled);
}

function textStream(rules: Rules): PersonalStream {
  let pending = '';
  return {
    next(fragment: string) {
      pending += fragment;
      const settled = pending.length - heldLength(pending, rules.guards);
      const shown = shownText(pending.slice(0, settled), rules);
      pending = pending.slice(settled);
      return shown;
    },
    flush() {
      const shown = shownText(pending, rules);
      pending = '';
      return shown;
    },
  };
}

function sentMessage(message: ToolChatMessage, rules: Rules): ToolChatMessage {
  const content = sentText(message.content, rules);
  if (!('toolCalls' in message) || !message.toolCalls)
    return { ...message, content };
  return {
    ...message,
    content,
    toolCalls: message.toolCalls.map((call) => ({
      ...call,
      arguments: sentText(call.arguments, rules),
    })),
  };
}

function maskedRules(rules: Rules): PersonalMask {
  return {
    sent: (input) => ({
      ...input,
      messages: input.messages.map((message) => sentMessage(message, rules)),
    }),
    shown: (text) => shownText(text, rules),
    shownCalls: (calls) =>
      calls.map((call) => ({
        ...call,
        arguments: shownText(call.arguments, rules),
      })),
    stream: () => textStream(rules),
  };
}

export function maskedExecutors(
  scope: ChatExecutors,
  mask: PersonalMask,
): ChatExecutors {
  const received = (result: ChatResult): ChatResult => ({
    ...result,
    text: mask.shown(result.text),
    ...(result.reasoning && { reasoning: mask.shown(result.reasoning) }),
    ...(result.toolCalls
      ? { toolCalls: mask.shownCalls(result.toolCalls) }
      : {}),
  });
  const execute: FreeChatExecutor = async (
    input,
    signal,
    _onDelta,
    model,
    permission,
  ) =>
    received(
      await scope.execute(
        mask.sent(input),
        signal,
        undefined,
        model,
        permission,
      ),
    );
  const inner = scope.stream;
  if (!inner) return { execute };
  return {
    execute,
    stream: async (input, signal, onDelta, model, permission) => {
      const channel = mask.stream();
      const thoughts = mask.stream();
      let digest: string | undefined;
      const result = await inner(
        mask.sent(input),
        signal,
        async (fragment, requestDigest, thinking) => {
          digest = requestDigest ?? digest;
          const shown = (thinking ? thoughts : channel).next(fragment);
          if (shown) await onDelta(shown, digest, thinking);
        },
        model,
        permission,
      );
      const end = thoughts.flush();
      if (end) await onDelta(end, digest, true);
      const tail = channel.flush();
      if (tail) await onDelta(tail, digest);
      return received(result);
    },
  };
}

const UNTOUCHED: PersonalMask = {
  sent: (input) => input,
  shown: (text) => text,
  shownCalls: (calls) => [...calls],
  stream: () => ({
    next: (fragment) => fragment,
    flush: () => '',
  }),
};

export function personalMask(
  identity: PersonalIdentity | undefined,
): PersonalMask {
  return identity ? maskedRules(identityRules(identity)) : UNTOUCHED;
}

export function localIdentity(): PersonalIdentity | undefined {
  let home: string;
  let user: string;
  let host: string;
  try {
    home = homedir();
    user = userInfo().username;
  } catch {
    return undefined;
  }
  if (!home || !user) return undefined;
  try {
    host = machineName();
  } catch {
    host = '';
  }
  return { home, user, host };
}
