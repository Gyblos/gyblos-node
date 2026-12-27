// `pnpm build:native --version <semver> --target <darwin-arm64|linux-x64|linux-arm64>… [--out dir] [--node path]`
// builds the packaged seller archives; --node reuses this machine's Node for a build for this machine.
import { parseArgs } from 'node:util';

import { buildNative, hostTarget, isNativeTarget } from './native-build';

const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    target: { type: 'string', multiple: true },
    out: { type: 'string' },
    node: { type: 'string' },
    'without-iroh': { type: 'boolean' },
  },
});
const version = values.version ?? '';
const withoutIroh = values['without-iroh'];
const out = values.out ?? (withoutIroh ? 'dist/native-https' : 'dist/native');
if (!VERSION.test(version)) throw new Error('--version takes a semver');
const targets = values.target ?? [hostTarget() ?? ''];
for (const target of targets)
  if (!isNativeTarget(target))
    throw new Error(`unsupported target: ${target || 'this machine'}`);
if (values.node && targets.some((target) => target !== hostTarget()))
  throw new Error("--node builds only this machine's target");
for (const target of targets) {
  if (!isNativeTarget(target)) continue;
  const built = await buildNative({
    version,
    target,
    out,
    withoutIroh,
    ...(values.node ? { node: values.node } : {}),
  });
  console.log(`${built.sha256}  ${built.archive}`);
}
