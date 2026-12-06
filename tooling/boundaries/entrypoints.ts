import { lstat, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

import ts from 'typescript';

import type { BoundaryEntry } from './analyze';
import { unwrapExpression } from './ast';
import { CROSS_APP_ENTRYPOINT_EXCEPTIONS } from './config';
import { isSafeSource } from './inventory';
import {
  isEsbuildModuleSpecifier,
  isNodeModuleSpecifier,
  isVmModuleSpecifier,
  validateRuntimeModuleLoading,
} from './runtime-loading';

const COMPOSITION_SOURCE_PATH = /^(?:apps|packages)\//;
const ESBUILD_ENTRYPOINT_CALLS = new Set(['build', 'buildSync', 'context']);
const WINDOWS_DRIVE_ENTRYPOINT = /^[a-zA-Z]:/;
const STATIC_BUILD_OPTIONS = new Set([
  'absPaths',
  'allowOverwrite',
  'assetNames',
  'banner',
  'bundle',
  'charset',
  'chunkNames',
  'color',
  'define',
  'drop',
  'dropLabels',
  'entryNames',
  'entryPoints',
  'external',
  'footer',
  'format',
  'globalName',
  'ignoreAnnotations',
  'jsx',
  'jsxDev',
  'jsxFactory',
  'jsxFragment',
  'jsxSideEffects',
  'keepNames',
  'legalComments',
  'lineLimit',
  'logLevel',
  'logLimit',
  'logOverride',
  'logStyle',
  'mangleCache',
  'mangleProps',
  'mangleQuoted',
  'metafile',
  'minify',
  'minifyIdentifiers',
  'minifySyntax',
  'minifyWhitespace',
  'outExtension',
  'outbase',
  'outdir',
  'outfile',
  'packages',
  'platform',
  'publicPath',
  'pure',
  'reserveProps',
  'sourceRoot',
  'sourcemap',
  'sourcesContent',
  'splitting',
  'supported',
  'target',
  'treeShaking',
  'write',
]);

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

function typeOnlyExport(statement: ts.ExportDeclaration): boolean {
  if (statement.isTypeOnly) return true;
  const clause = statement.exportClause;
  return (
    clause !== undefined &&
    ts.isNamedExports(clause) &&
    clause.elements.length > 0 &&
    clause.elements.every((element) => element.isTypeOnly)
  );
}

function validateNoRuntimeModuleReexports(sourceFile: ts.SourceFile): void {
  for (const statement of sourceFile.statements)
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      (isEsbuildModuleSpecifier(statement.moduleSpecifier.text) ||
        isNodeModuleSpecifier(statement.moduleSpecifier.text) ||
        isVmModuleSpecifier(statement.moduleSpecifier.text)) &&
      !typeOnlyExport(statement)
    )
      throw new Error('Cannot statically analyze an esbuild reference.');
}

function importedEsbuildEntrypointCalls(
  sourceFile: ts.SourceFile,
): Set<string> {
  const entrypointCalls = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !isEsbuildModuleSpecifier(statement.moduleSpecifier.text)
    )
      continue;
    const clause = statement.importClause;
    if (clause?.isTypeOnly) continue;
    if (clause === undefined)
      throw new Error('Cannot statically analyze an esbuild reference.');
    if (
      statement.moduleSpecifier.text !== 'esbuild' ||
      clause.name !== undefined ||
      clause.namedBindings === undefined ||
      !ts.isNamedImports(clause.namedBindings)
    )
      throw new Error('Cannot statically analyze an esbuild reference.');
    for (const element of clause.namedBindings.elements) {
      if (element.isTypeOnly) continue;
      const name = element.propertyName?.text ?? element.name.text;
      if (!ESBUILD_ENTRYPOINT_CALLS.has(name))
        throw new Error('Cannot statically analyze an esbuild reference.');
      entrypointCalls.add(element.name.text);
    }
  }
  return entrypointCalls;
}

function validateImportedEsbuildUses(
  sourceFile: ts.SourceFile,
  imported: Set<string>,
): void {
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && imported.has(node.text)) {
      const parent = node.parent;
      const isImportName = ts.isImportSpecifier(parent);
      const isPropertyName =
        (ts.isPropertyAssignment(parent) ||
          ts.isPropertyAccessExpression(parent) ||
          ts.isMethodDeclaration(parent) ||
          ts.isGetAccessorDeclaration(parent) ||
          ts.isSetAccessorDeclaration(parent)) &&
        parent.name === node;
      const isDirectCall =
        ts.isCallExpression(parent) && parent.expression === node;
      if (!isImportName && !isPropertyName && !isDirectCall)
        throw new Error('Cannot statically analyze an esbuild reference.');
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function staticString(expression: ts.Expression): string {
  const unwrapped = unwrapExpression(expression);
  if (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped)
  )
    return unwrapped.text;
  throw new Error('Cannot statically analyze an entry point string.');
}

function namedInput(object: ts.ObjectLiteralExpression): string {
  let input: ts.Expression | null = null;
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) throw new Error('Spread input.');
    if (ts.isComputedPropertyName(property.name))
      throw new Error('Computed input.');
    if (!ts.isPropertyAssignment(property))
      throw new Error('Cannot statically analyze a named input object.');
    if (propertyName(property.name) !== 'in') continue;
    if (input !== null) throw new Error('Duplicate input.');
    input = property.initializer;
  }
  if (input === null) throw new Error('Input object has no input.');
  return staticString(input);
}

function entrypointStrings(initializer: ts.Expression): string[] {
  const unwrapped = unwrapExpression(initializer);
  const specifiers: string[] = [];
  if (ts.isArrayLiteralExpression(unwrapped)) {
    for (const element of unwrapped.elements) {
      if (ts.isSpreadElement(element)) throw new Error('Spread entry point.');
      const item = unwrapExpression(element);
      if (
        ts.isStringLiteral(item) ||
        ts.isNoSubstitutionTemplateLiteral(item)
      ) {
        specifiers.push(item.text);
        continue;
      }
      if (ts.isObjectLiteralExpression(item)) {
        specifiers.push(namedInput(item));
        continue;
      }
      throw new Error('Cannot statically analyze an entry point.');
    }
    return [...new Set(specifiers)];
  }
  if (ts.isObjectLiteralExpression(unwrapped)) {
    for (const property of unwrapped.properties) {
      if (ts.isSpreadAssignment(property))
        throw new Error('Spread entry point.');
      if (ts.isComputedPropertyName(property.name))
        throw new Error('Computed entry point.');
      if (!ts.isPropertyAssignment(property))
        throw new Error('Cannot statically analyze an entry point object.');
      specifiers.push(staticString(property.initializer));
    }
    return [...new Set(specifiers)];
  }
  throw new Error('Cannot statically analyze entry points.');
}

function buildEntrypointStrings(node: ts.CallExpression): string[] {
  const argument = node.arguments[0];
  if (argument === undefined) return [];
  const options = unwrapExpression(argument);
  if (!ts.isObjectLiteralExpression(options))
    throw new Error('Cannot statically analyze build options.');
  let entryPoints: ts.Expression | null = null;
  for (const property of options.properties) {
    if (ts.isSpreadAssignment(property))
      throw new Error('Cannot statically analyze build options.');
    if (ts.isComputedPropertyName(property.name))
      throw new Error('Cannot statically analyze build options.');
    const name = propertyName(property.name);
    if (name === null || !STATIC_BUILD_OPTIONS.has(name))
      throw new Error('Cannot statically analyze build options.');
    if (name !== 'entryPoints') continue;
    if (entryPoints !== null || !ts.isPropertyAssignment(property))
      throw new Error('Cannot statically analyze entry points.');
    entryPoints = property.initializer;
  }
  return entryPoints === null ? [] : entrypointStrings(entryPoints);
}

function esbuildEntrypointStrings(sourceFile: ts.SourceFile): string[] {
  validateNoRuntimeModuleReexports(sourceFile);
  validateRuntimeModuleLoading(sourceFile);
  const imported = importedEsbuildEntrypointCalls(sourceFile);
  validateImportedEsbuildUses(sourceFile, imported);
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && imported.has(callee.text))
        specifiers.push(...buildEntrypointStrings(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...new Set(specifiers)];
}

function entrypointTarget(source: string, specifier: string): string {
  if (
    specifier.length === 0 ||
    specifier.includes('\\') ||
    specifier.includes('\0') ||
    posix.isAbsolute(specifier) ||
    WINDOWS_DRIVE_ENTRYPOINT.test(specifier)
  )
    throw new Error('Cannot statically analyze an entry point path.');
  const sourceApp = source.match(/^apps\/([^/]+)\//)?.[1];
  if (sourceApp === undefined)
    throw new Error('Cannot statically analyze an entry point source.');
  const target = posix.normalize(posix.join('apps', sourceApp, specifier));
  if (
    target === '..' ||
    target.startsWith('../') ||
    target.length === 0 ||
    !/\.(?:[cm]?js|[cm]?tsx?)$/.test(target)
  )
    throw new Error('Cannot statically analyze an entry point path.');
  return target;
}

export async function crossAppEntrypointEntries(
  files: string[],
  root: string,
): Promise<BoundaryEntry[]> {
  const entries: BoundaryEntry[] = [];
  for (const source of files.filter((file) =>
    COMPOSITION_SOURCE_PATH.test(file),
  )) {
    const script = ts.createSourceFile(
      source,
      await readFile(join(root, source), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    let specifiers: string[];
    try {
      specifiers = esbuildEntrypointStrings(script);
    } catch {
      throw new Error(`Cannot statically analyze entry points in ${source}.`);
    }
    for (const specifier of specifiers) {
      let target: string;
      try {
        target = entrypointTarget(source, specifier);
      } catch {
        throw new Error(`Cannot statically analyze entry points in ${source}.`);
      }
      let safe = false;
      try {
        safe =
          (await isSafeSource(root, target)) &&
          (await lstat(join(root, target))).isFile();
      } catch {
        safe = false;
      }
      if (!safe) throw new Error(`Cannot validate entry points in ${source}.`);
      const sourceApp = source.match(/^apps\/([^/]+)\//)?.[1];
      const targetApp = target.match(/^apps\/([^/]+)\//)?.[1];
      if (
        sourceApp === undefined ||
        targetApp === undefined ||
        sourceApp === targetApp
      )
        continue;
      if (
        CROSS_APP_ENTRYPOINT_EXCEPTIONS.some(
          (exception) =>
            exception.source === source && exception.target === target,
        )
      )
        continue;
      entries.push({
        rule: 'undocumented-cross-app-entrypoint',
        source,
        target,
      });
    }
  }
  return entries;
}
