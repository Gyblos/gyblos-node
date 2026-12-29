import { DIAGNOSTICS } from '@gyblos/config';
import type { MemorySnapshot } from '@gyblos/runtime/memory';

export * from '@gyblos/runtime/memory';

export function hasCgroupMemory(): Promise<boolean> {
  return Promise.resolve(true);
}

export function memorySnapshot(): Promise<MemorySnapshot> {
  return Promise.resolve({
    source: DIAGNOSTICS.memorySources.fallback,
    vmAvailableBytes: DIAGNOSTICS.minimumVmAvailableBytes,
    cgroup: null,
  });
}
