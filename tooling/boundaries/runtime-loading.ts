import { posix } from 'node:path';

import ts from 'typescript';

import { accessedName, unwrapExpression } from './ast';

export function isNodeModuleSpecifier(specifier: string): boolean {
  return specifier === 'node:module' || specifier === 'module';
}

export function isVmModuleSpecifier(specifier: string): boolean {
  return specifier === 'node:vm' || specifier === 'vm';
}

export function isEsbuildModuleSpecifier(specifier: string): boolean {
  const normalized = posix.normalize(specifier.replaceAll('\\', '/'));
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
      !isNodeModuleSpecifier(statement.moduleSpecifier.text)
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
      if (imported !== 'createRequire')
        throw new Error('Cannot statically analyze an esbuild reference.');
      names.add(element.name.text);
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

function isRequireCallee(expression: ts.Expression): boolean {
  const callee = unwrapExpression(expression);
  if (ts.isIdentifier(callee)) return callee.text === 'require';
  if (
    !ts.isPropertyAccessExpression(callee) &&
    !ts.isElementAccessExpression(callee)
  )
    return false;
  return accessedName(callee) === 'require';
}

function validateModuleLoadCall(node: ts.CallExpression): void {
  const specifier = moduleSpecifier(node.arguments[0]);
  if (
    specifier === null ||
    isEsbuildModuleSpecifier(specifier) ||
    isNodeModuleSpecifier(specifier) ||
    isVmModuleSpecifier(specifier)
  )
    throw new Error('Cannot statically analyze an esbuild reference.');
}

function validateImportEquals(sourceFile: ts.SourceFile): void {
  for (const statement of sourceFile.statements) {
    if (!ts.isImportEqualsDeclaration(statement)) continue;
    const reference = statement.moduleReference;
    if (
      ts.isExternalModuleReference(reference) &&
      ts.isStringLiteral(reference.expression) &&
      (isEsbuildModuleSpecifier(reference.expression.text) ||
        isNodeModuleSpecifier(reference.expression.text))
    )
      throw new Error('Cannot statically analyze an esbuild reference.');
  }
}

function validateWorkingDirectoryReferences(node: ts.Node): void {
  if (
    (ts.isIdentifier(node) &&
      (node.text === 'chdir' || node.text === 'getBuiltinModule')) ||
    ((ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
      (accessedName(node) === 'chdir' ||
        accessedName(node) === 'getBuiltinModule'))
  )
    throw new Error('Cannot statically analyze the build working directory.');
}

function validateDynamicCodeModuleImports(sourceFile: ts.SourceFile): void {
  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      isVmModuleSpecifier(statement.moduleSpecifier.text)
    )
      throw new Error('Cannot statically analyze dynamic code execution.');
  }
}

function validateDynamicCodeReferences(node: ts.Node): void {
  if (
    ts.isIdentifier(node) &&
    (node.text === 'eval' || node.text === 'Function')
  )
    throw new Error('Cannot statically analyze dynamic code execution.');
}

function validateProcessUse(node: ts.Node): void {
  if (ts.isIdentifier(node) && node.text === 'process') {
    const parent = node.parent;
    const isObjectAccess =
      (ts.isPropertyAccessExpression(parent) ||
        ts.isElementAccessExpression(parent)) &&
      parent.expression === node;
    if (!isObjectAccess)
      throw new Error('Cannot statically analyze the build working directory.');
  }
  if (ts.isElementAccessExpression(node)) {
    const object = unwrapExpression(node.expression);
    if (ts.isIdentifier(object) && object.text === 'process')
      throw new Error('Cannot statically analyze the build working directory.');
  }
}

function validateCallExpression(
  node: ts.CallExpression,
  factories: Set<string>,
  requireBindings: Set<string>,
): void {
  const callee = unwrapExpression(node.expression);
  if (callee.kind === ts.SyntaxKind.ImportKeyword) validateModuleLoadCall(node);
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
    isRequireCallee(callee) ||
    (ts.isIdentifier(callee) && requireBindings.has(callee.text))
  )
    validateModuleLoadCall(node);
}

function validateRequireUse(node: ts.Node, requireBindings: Set<string>): void {
  if (
    ts.isIdentifier(node) &&
    node.text === 'require' &&
    !requireBindings.has(node.text)
  ) {
    const parent = node.parent;
    const isDirectCall =
      ts.isCallExpression(parent) && parent.expression === node;
    const isModuleCall =
      ts.isPropertyAccessExpression(parent) &&
      parent.name === node &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent;
    if (!isDirectCall && !isModuleCall)
      throw new Error('Cannot statically analyze an esbuild reference.');
  }
  if (
    (ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
    accessedName(node) === 'require' &&
    !(ts.isCallExpression(node.parent) && node.parent.expression === node)
  )
    throw new Error('Cannot statically analyze an esbuild reference.');
}

function validateFactoryUse(node: ts.Node, factories: Set<string>): void {
  if (!ts.isIdentifier(node) || !factories.has(node.text)) return;
  const parent = node.parent;
  const isImportName = ts.isImportSpecifier(parent);
  const isDirectFactoryCall =
    ts.isCallExpression(parent) && parent.expression === node;
  if (!isImportName && !isDirectFactoryCall)
    throw new Error('Cannot statically analyze an esbuild reference.');
}

function validateCreatedRequireUse(
  node: ts.Node,
  requireBindings: Set<string>,
): void {
  if (!ts.isIdentifier(node) || !requireBindings.has(node.text)) return;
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

export function validateRuntimeModuleLoading(sourceFile: ts.SourceFile): void {
  validateImportEquals(sourceFile);
  validateDynamicCodeModuleImports(sourceFile);
  const factories = createRequireNames(sourceFile);
  const requireBindings = createdRequireBindings(sourceFile, factories);
  const visit = (node: ts.Node): void => {
    validateWorkingDirectoryReferences(node);
    validateDynamicCodeReferences(node);
    validateProcessUse(node);
    if (ts.isCallExpression(node))
      validateCallExpression(node, factories, requireBindings);
    validateRequireUse(node, requireBindings);
    validateFactoryUse(node, factories);
    validateCreatedRequireUse(node, requireBindings);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}
