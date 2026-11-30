import { lstat, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

import ts from 'typescript';

import type { BoundaryEntry } from './analyze';
import { CROSS_APP_ENTRYPOINT_EXCEPTIONS } from './config';
import { isSafeSource } from './inventory';

const COMPOSITION_SOURCE_PATH = /^(?:apps|packages)\//;
const ESBUILD_ENTRYPOINT_CALLS = new Set(['build', 'buildSync', 'context']);
const WINDOWS_DRIVE_ENTRYPOINT = /^[a-zA-Z]:/;

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  )
    current = current.expression;
  return current;
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

type EsbuildBindings = {
  entrypointCalls: Set<string>;
  moduleObjects: Set<string>;
};

function validateNoEsbuildReexports(sourceFile: ts.SourceFile): void {
  for (const statement of sourceFile.statements)
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === 'esbuild'
    )
      throw new Error('Cannot statically analyze an esbuild reference.');
}

function importedEsbuildBindings(sourceFile: ts.SourceFile): EsbuildBindings {
  const entrypointCalls = new Set<string>();
  const moduleObjects = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== 'esbuild'
    )
      continue;
    const clause = statement.importClause;
    if (clause === undefined) continue;
    if (clause.name !== undefined) moduleObjects.add(clause.name.text);
    const namedBindings = clause.namedBindings;
    if (namedBindings === undefined) continue;
    if (ts.isNamespaceImport(namedBindings)) {
      moduleObjects.add(namedBindings.name.text);
      continue;
    }
    for (const element of namedBindings.elements) {
      const name = element.propertyName?.text ?? element.name.text;
      if (ESBUILD_ENTRYPOINT_CALLS.has(name))
        entrypointCalls.add(element.name.text);
    }
  }
  return { entrypointCalls, moduleObjects };
}

function accessedName(expression: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (
    ts.isElementAccessExpression(expression) &&
    (ts.isStringLiteral(expression.argumentExpression) ||
      ts.isNoSubstitutionTemplateLiteral(expression.argumentExpression))
  )
    return expression.argumentExpression.text;
  return null;
}

function isEsbuildEntrypointCall(
  node: ts.CallExpression,
  imported: EsbuildBindings,
): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return imported.entrypointCalls.has(callee.text);
  if (
    !ts.isPropertyAccessExpression(callee) &&
    !ts.isElementAccessExpression(callee)
  )
    return false;
  const name = accessedName(callee);
  const object = unwrapExpression(callee.expression);
  return (
    name !== null &&
    ESBUILD_ENTRYPOINT_CALLS.has(name) &&
    ts.isIdentifier(object) &&
    imported.moduleObjects.has(object.text)
  );
}

function validateModuleObjectUse(
  node: ts.Identifier,
  parent: ts.Node,
): boolean {
  if (ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return true;
  if (
    (!ts.isPropertyAccessExpression(parent) &&
      !ts.isElementAccessExpression(parent)) ||
    parent.expression !== node
  )
    return false;
  const name = accessedName(parent);
  if (name === null) return false;
  if (!ESBUILD_ENTRYPOINT_CALLS.has(name)) return true;
  const grandparent = parent.parent;
  return ts.isCallExpression(grandparent) && grandparent.expression === parent;
}

function validateImportedEsbuildUses(
  sourceFile: ts.SourceFile,
  imported: EsbuildBindings,
): void {
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if (imported.entrypointCalls.has(node.text)) {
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
      if (
        imported.moduleObjects.has(node.text) &&
        !validateModuleObjectUse(node, parent)
      )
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
    if (name === null)
      throw new Error('Cannot statically analyze build options.');
    if (name === 'absWorkingDir')
      throw new Error('Cannot statically analyze the build working directory.');
    if (name !== 'entryPoints') continue;
    if (entryPoints !== null || !ts.isPropertyAssignment(property))
      throw new Error('Cannot statically analyze entry points.');
    entryPoints = property.initializer;
  }
  return entryPoints === null ? [] : entrypointStrings(entryPoints);
}

function isEsbuildModuleReference(node: ts.CallExpression): boolean {
  const argument = node.arguments[0];
  if (
    argument === undefined ||
    (!ts.isStringLiteral(argument) &&
      !ts.isNoSubstitutionTemplateLiteral(argument)) ||
    argument.text !== 'esbuild'
  )
    return false;
  return (
    node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === 'require')
  );
}

function esbuildEntrypointStrings(sourceFile: ts.SourceFile): string[] {
  validateNoEsbuildReexports(sourceFile);
  const imported = importedEsbuildBindings(sourceFile);
  validateImportedEsbuildUses(sourceFile, imported);
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      if (isEsbuildModuleReference(node))
        throw new Error('Cannot statically analyze an esbuild reference.');
      if (isEsbuildEntrypointCall(node, imported))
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
  if (target === '..' || target.startsWith('../') || target.length === 0)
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
