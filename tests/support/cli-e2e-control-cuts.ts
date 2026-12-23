import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import type { Endpoint } from '@number0/iroh';

import { CLI_E2E_ENV } from './cli-e2e-constants';
import {
  CONTROL_CUTS,
  cutEndpoint,
  type ControlCut,
} from './control-cut-endpoint';

export function readControlCuts(path: string): ControlCut[] {
  if (!existsSync(path)) return [];
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(value)) throw new Error('Invalid CLI E2E control cuts.');
  return Object.values(CONTROL_CUTS).filter((cut) => value.includes(cut));
}

export function writeControlCuts(path: string, cuts: readonly ControlCut[]) {
  const next = `${path}.${process.pid}`;
  writeFileSync(next, JSON.stringify(cuts));
  renameSync(next, path);
}

export function cutControlFromFile(endpoint: Endpoint) {
  const path = process.env[CLI_E2E_ENV.controlCuts];
  if (!path) return;
  cutEndpoint(endpoint, (...steps) => {
    const cuts = readControlCuts(path);
    const cut = cuts.find((step) => steps.includes(step));
    if (cut)
      writeControlCuts(
        path,
        cuts.filter((step) => step !== cut),
      );
    return cut;
  });
}
