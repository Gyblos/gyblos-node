import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import type { CliTableOwner } from './cli-literal-words';

function modulePath(from: string, specifier: string): string | undefined {
  if (specifier.startsWith('file:')) {
    try {
      return fileURLToPath(specifier);
    } catch {
      return undefined;
    }
  }
  if (specifier.startsWith('@gyblos/node-app/'))
    return resolve(
      'apps/node/src',
      specifier.slice('@gyblos/node-app/'.length),
    );
  const workspace = /^@gyblos\/([\w-]+)\/(.+)$/.exec(specifier);
  if (workspace) return resolve(`packages/${workspace[1]}/src/${workspace[2]}`);
  if (!specifier.startsWith('.') && !isAbsolute(specifier)) return undefined;
  return resolve(dirname(from), specifier);
}

export function cliProgram(sources: ReadonlyMap<string, string>): ts.Program {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    noLib: true,
    types: [],
    noEmit: true,
  };
  const files = new Map(
    [...sources].map(([path, text]) => [resolve(path), text]),
  );
  const host = ts.createCompilerHost(options, true);
  host.readFile = (path) => files.get(resolve(path));
  host.fileExists = (path) => files.has(resolve(path));
  host.directoryExists = () => false;
  host.getSourceFile = (path, target) => {
    const text = host.readFile(path);
    return text === undefined
      ? undefined
      : ts.createSourceFile(path, text, target, true);
  };
  host.resolveModuleNames = (names, from) =>
    names.map((name) => {
      const path = modulePath(from, name);
      if (!path) return undefined;
      const resolvedFileName = path.replace(/\.[jt]s$/, '') + '.ts';
      return host.fileExists(resolvedFileName)
        ? { resolvedFileName }
        : undefined;
    });
  return ts.createProgram([...files.keys()], options, host);
}

export function targetOf(
  checker: ts.TypeChecker,
  node: ts.Node,
): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;
}

function moduleName(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      ? node.moduleSpecifier.text
      : undefined;
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  )
    return ts.isStringLiteral(node.moduleReference.expression)
      ? node.moduleReference.expression.text
      : undefined;
  return ts.isSourceFile(node) ? undefined : moduleName(node.parent);
}

function namespaceSource(
  checker: ts.TypeChecker,
  node: ts.Expression,
  seen = new Set<ts.Node>(),
): string | undefined {
  if (seen.has(node)) return undefined;
  seen.add(node);
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
  if (!declaration) return undefined;
  if (ts.isVariableDeclaration(declaration) && declaration.initializer)
    return namespaceSource(checker, declaration.initializer, seen);
  if (
    ts.isNamespaceImport(declaration) ||
    ts.isImportEqualsDeclaration(declaration)
  )
    return moduleName(declaration);
  return undefined;
}

function checkStar(
  module: ts.Expression,
  checker: ts.TypeChecker,
  check: (
    node: ts.Node,
    names: string[],
    specifier: string | undefined,
  ) => void,
): void {
  const symbol = checker.getSymbolAtLocation(module);
  if (!symbol) return;
  for (const member of checker.getExportsOfModule(symbol)) {
    const declaration = member.declarations?.[0];
    if (
      declaration &&
      (ts.isVariableDeclaration(declaration) ||
        ts.isExportSpecifier(declaration))
    )
      check(declaration.name, [member.name], undefined);
  }
}

export function importedTables(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  owners: readonly CliTableOwner[],
): string[] {
  const unknown = new Set<string>();
  function check(
    node: ts.Node,
    names: string[],
    specifier: string | undefined,
  ): void {
    const target = targetOf(checker, node);
    const declaration = target?.declarations?.[0];
    const original = declaration ? target?.name : names.at(-1);
    if (original && !names.includes(original)) names.push(original);
    const path =
      declaration?.getSourceFile().fileName ??
      (specifier && modulePath(file.fileName, specifier));
    for (const name of names) {
      if (!name.endsWith('_COMMANDS')) continue;
      if (
        owners.some(
          (owner) =>
            owner.name === name &&
            (!original || original === name) &&
            path &&
            resolve(owner.file) ===
              resolve(path.replace(/\.[jt]s$/, '') + '.ts'),
        )
      )
        continue;
      unknown.add(name);
    }
  }
  function visit(node: ts.Node): void {
    if (
      ts.isExportDeclaration(node) &&
      !node.exportClause &&
      node.moduleSpecifier
    )
      checkStar(node.moduleSpecifier, checker, check);
    if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
      const names = [node.name.text];
      if (node.propertyName) names.push(node.propertyName.text);
      check(node.name, names, moduleName(node));
    } else if (
      (ts.isNamespaceImport(node) ||
        ts.isImportClause(node) ||
        ts.isImportEqualsDeclaration(node) ||
        ts.isNamespaceExport(node)) &&
      node.name
    ) {
      check(node.name, [node.name.text], moduleName(node));
    } else if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const key = ts.isPropertyAccessExpression(node)
        ? node.name
        : node.argumentExpression;
      if (ts.isPropertyAccessExpression(node) || ts.isStringLiteralLike(key)) {
        const source = namespaceSource(checker, node.expression);
        if (source && (ts.isIdentifier(key) || ts.isStringLiteralLike(key)))
          check(key, [key.text], source);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return [...unknown];
}
