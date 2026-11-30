import ts from 'typescript';

import { accessedName, unwrapExpression } from './ast';

export function isNodeModuleSpecifier(specifier: string): boolean {
  return specifier === 'node:module' || specifier === 'module';
}

export function isEsbuildModuleSpecifier(specifier: string): boolean {
  const normalized = specifier.replaceAll('\\', '/');
  return (
    normalized === 'esbuild' ||
    normalized.startsWith('esbuild/') ||
    /(?:^|\/)node_modules\/esbuild(?:\/|$)/.test(normalized)
  );
}

function moduleSpecifier(expression: ts.Expression | undefined): string | null {
  if (expression === undefined) return null;
  const unwrapped = unwrapExpression(expression);
  if (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped)
  )
    return unwrapped.text;
  return null;
}

function createRequireNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      (statement.moduleSpecifier.text !== 'node:module' &&
        statement.moduleSpecifier.text !== 'module')
    )
      continue;
    if (statement.importClause?.isTypeOnly) continue;
    const namedBindings = statement.importClause?.namedBindings;
    if (
      statement.importClause?.name !== undefined ||
      (namedBindings !== undefined && ts.isNamespaceImport(namedBindings))
    )
      throw new Error('Cannot statically analyze an esbuild reference.');
    if (namedBindings === undefined || !ts.isNamedImports(namedBindings))
      continue;
    for (const element of namedBindings.elements) {
      if (element.isTypeOnly) continue;
      const imported = element.propertyName?.text ?? element.name.text;
      if (imported === 'createRequire') names.add(element.name.text);
    }
  }
  return names;
}

function isCreateRequireCallee(
  expression: ts.Expression,
  factories: Set<string>,
): boolean {
  const callee = unwrapExpression(expression);
  if (ts.isIdentifier(callee))
    return callee.text === 'createRequire' || factories.has(callee.text);
  if (
    !ts.isPropertyAccessExpression(callee) &&
    !ts.isElementAccessExpression(callee)
  )
    return false;
  return accessedName(callee) === 'createRequire';
}

function createdRequireBindings(
  sourceFile: ts.SourceFile,
  factories: Set<string>,
): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const initializer = unwrapExpression(node.initializer);
      if (
        ts.isCallExpression(initializer) &&
        isCreateRequireCallee(initializer.expression, factories)
      )
        names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

function validateModuleLoadCall(node: ts.CallExpression): void {
  const specifier = moduleSpecifier(node.arguments[0]);
  if (
    specifier === null ||
    isEsbuildModuleSpecifier(specifier) ||
    specifier === 'node:module' ||
    specifier === 'module'
  )
    throw new Error('Cannot statically analyze an esbuild reference.');
}

export function validateRuntimeModuleLoading(sourceFile: ts.SourceFile): void {
  const factories = createRequireNames(sourceFile);
  const requireBindings = createdRequireBindings(sourceFile, factories);
  const visit = (node: ts.Node): void => {
    if (
      (ts.isIdentifier(node) &&
        (node.text === 'chdir' || node.text === 'getBuiltinModule')) ||
      ((ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
        (accessedName(node) === 'chdir' ||
          accessedName(node) === 'getBuiltinModule'))
    )
      throw new Error('Cannot statically analyze the build working directory.');
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (callee.kind === ts.SyntaxKind.ImportKeyword)
        validateModuleLoadCall(node);
      if (
        ts.isCallExpression(callee) &&
        isCreateRequireCallee(callee.expression, factories)
      )
        throw new Error('Cannot statically analyze an esbuild reference.');
      if (isCreateRequireCallee(callee, factories)) {
        const parent = node.parent;
        const isBinding =
          ts.isVariableDeclaration(parent) && parent.initializer === node;
        const isResolve =
          (ts.isPropertyAccessExpression(parent) ||
            ts.isElementAccessExpression(parent)) &&
          parent.expression === node &&
          accessedName(parent) === 'resolve';
        if (!isBinding && !isResolve)
          throw new Error('Cannot statically analyze an esbuild reference.');
      }
      if (
        (ts.isIdentifier(callee) && callee.text === 'chdir') ||
        ((ts.isPropertyAccessExpression(callee) ||
          ts.isElementAccessExpression(callee)) &&
          accessedName(callee) === 'chdir')
      )
        throw new Error(
          'Cannot statically analyze the build working directory.',
        );
      if (
        ts.isIdentifier(callee) &&
        (callee.text === 'require' || requireBindings.has(callee.text))
      )
        validateModuleLoadCall(node);
    }
    if (ts.isIdentifier(node) && factories.has(node.text)) {
      const parent = node.parent;
      const isImportName = ts.isImportSpecifier(parent);
      const isDirectFactoryCall =
        ts.isCallExpression(parent) && parent.expression === node;
      if (!isImportName && !isDirectFactoryCall)
        throw new Error('Cannot statically analyze an esbuild reference.');
    }
    if (ts.isIdentifier(node) && requireBindings.has(node.text)) {
      const parent = node.parent;
      const isDeclaration =
        ts.isVariableDeclaration(parent) && parent.name === node;
      const isDirectCall =
        ts.isCallExpression(parent) && parent.expression === node;
      const isResolve =
        (ts.isPropertyAccessExpression(parent) ||
          ts.isElementAccessExpression(parent)) &&
        parent.expression === node &&
        accessedName(parent) === 'resolve';
      if (!isDeclaration && !isDirectCall && !isResolve)
        throw new Error('Cannot statically analyze an esbuild reference.');
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}
