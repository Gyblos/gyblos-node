import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface TaskDefinition {
  id: string;
  base: string;
  prompt: string;
  hiddenTest: string;
  brokenPatch: string | undefined;
  fixture: string | undefined;
  referencePatch: string;
  timeoutMs: number;
  maxTurns: number;
  allowedPaths: string[];
  directory: string;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TASKS = join(ROOT, 'tooling', 'context-audit', 'tasks');

function stringField(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new Error(`task.json: ${name} must be a non-empty string`);
  return value;
}

function numberField(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new Error(`task.json: ${name} must be a positive integer`);
  return value;
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    throw new Error(`task.json: ${name} must be a string array`);
  return value;
}

export function taskIds(): string[] {
  return readdirSync(TASKS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function loadTask(id: string): TaskDefinition {
  const directory = join(TASKS, id);
  const manifest = join(directory, 'task.json');
  if (!existsSync(manifest)) throw new Error(`unknown task: ${id}`);
  const value: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
  if (typeof value !== 'object' || value === null)
    throw new Error(`${id}: task.json must be an object`);
  const record = value as Record<string, unknown>;
  const task: TaskDefinition = {
    id: stringField(record.id, 'id'),
    base: stringField(record.base, 'base'),
    prompt: join(directory, stringField(record.prompt, 'prompt')),
    hiddenTest: join(directory, stringField(record.hiddenTest, 'hiddenTest')),
    brokenPatch:
      typeof record.brokenPatch === 'string'
        ? join(directory, record.brokenPatch)
        : undefined,
    fixture:
      typeof record.fixture === 'string'
        ? join(directory, record.fixture)
        : undefined,
    referencePatch: join(
      directory,
      stringField(record.referencePatch, 'referencePatch'),
    ),
    timeoutMs: numberField(record.timeoutMs, 'timeoutMs'),
    maxTurns: numberField(record.maxTurns, 'maxTurns'),
    allowedPaths: stringList(record.allowedPaths, 'allowedPaths'),
    directory,
  };
  if (task.id !== id)
    throw new Error(`${id}: id field must match the directory`);
  for (const path of [
    task.prompt,
    task.hiddenTest,
    task.brokenPatch,
    task.fixture,
    task.referencePatch,
  ])
    if (path !== undefined && !existsSync(path))
      throw new Error(`${id}: missing ${path}`);
  return task;
}
