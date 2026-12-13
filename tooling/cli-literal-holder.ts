import ts from 'typescript';

export const USE = {
  COMPARISON: 'comparison',
  LOOKUP: 'lookup',
  ARGUMENT: 'argument',
} as const;
export type UseKind = (typeof USE)[keyof typeof USE];

export const LOOKUP_METHODS: ReadonlySet<string> = new Set([
  'includes',
  'indexOf',
  'lastIndexOf',
  'has',
  'get',
]);
export const MATCH_METHODS: ReadonlySet<string> = new Set([
  'includes',
  'indexOf',
  'lastIndexOf',
  'has',
  'startsWith',
  'endsWith',
]);
export const REGISTER_METHODS: ReadonlySet<string> = new Set([
  'set',
  'add',
  'delete',
]);
export const REFLECT_KEY_METHODS: ReadonlySet<string> = new Set([
  'get',
  'has',
  'set',
  'deleteProperty',
]);

export const LOGICAL_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const INLINE_LOOKUP = 'an inline lookup';

interface Holder {
  readonly name: string;
  readonly topLevel: boolean;
}

export type StringNode = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral;

export function unwrapOperand(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  )
    current = current.expression;
  return current;
}

export function isStringNode(node: ts.Node): node is StringNode {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

export function keyText(expression: ts.Expression): string | undefined {
  const key = unwrapOperand(expression);
  return isStringNode(key) ? key.text : undefined;
}

export function operand(expression: ts.Expression): ts.Expression {
  const value = unwrapOperand(expression);
  return ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.CommaToken
    ? operand(value.right)
    : value;
}

export function isArrayFromCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'Array' &&
    node.expression.name.text === 'from'
  );
}

export function isArrayConstructorExpression(
  node: ts.Node,
): node is ts.CallExpression | ts.NewExpression {
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return false;
  const target =
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'of'
      ? node.expression.expression
      : node.expression;
  return ts.isIdentifier(target) && target.text === 'Array';
}

function keepsValue(node: ts.Node): boolean {
  return (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isSpreadElement(node)
  );
}

function isBranch(parent: ts.Node, current: ts.Node): boolean {
  if (ts.isConditionalExpression(parent)) return parent.condition !== current;
  return (
    ts.isBinaryExpression(parent) &&
    LOGICAL_OPERATORS.has(parent.operatorToken.kind)
  );
}

function isInlineLookup(current: ts.Node, parent: ts.Node): boolean {
  return (
    (ts.isArrayLiteralExpression(current) || ts.isNewExpression(current)) &&
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === current &&
    LOOKUP_METHODS.has(parent.name.text)
  );
}

function isTopLevelConstant(node: ts.VariableDeclaration): boolean {
  const statement = node.parent.parent;
  return ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
}

function bindingHolder(
  parent: ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement,
  current: ts.Node,
): Holder | undefined {
  if (parent.initializer !== current || !ts.isIdentifier(parent.name))
    return undefined;
  return {
    name: parent.name.text,
    topLevel: ts.isVariableDeclaration(parent) && isTopLevelConstant(parent),
  };
}

function targetName(node: ts.Expression): string | undefined {
  const target = unwrapOperand(node);
  if (ts.isIdentifier(target)) return target.text;
  if (ts.isPropertyAccessExpression(target)) {
    const base = targetName(target.expression);
    return base === undefined
      ? target.name.text
      : `${base}.${target.name.text}`;
  }
  return undefined;
}

function assignedHolder(left: ts.Expression): Holder | undefined {
  const target = unwrapOperand(left);
  if (ts.isElementAccessExpression(target)) {
    const base = targetName(target.expression);
    return base === undefined
      ? undefined
      : { name: `${base}[]`, topLevel: false };
  }
  const name = targetName(target);
  return name === undefined ? undefined : { name, topLevel: false };
}

function isDestructured(object: ts.ObjectLiteralExpression): boolean {
  const declaration = object.parent;
  return (
    ts.isVariableDeclaration(declaration) &&
    declaration.initializer === object &&
    ts.isObjectBindingPattern(declaration.name)
  );
}

function destructuredHolder(
  property: ts.PropertyAssignment,
): Holder | undefined {
  const name = propertyKeyText(property.name);
  return name === undefined ? undefined : { name, topLevel: false };
}

export function propertyKeyText(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name)
    ? name.text
    : undefined;
}

export function heldBy(literal: ts.Node): Holder | undefined {
  let current: ts.Node = literal;
  for (;;) {
    const parent: ts.Node | undefined = current.parent;
    if (parent === undefined) return undefined;
    if (isInlineLookup(current, parent))
      return { name: INLINE_LOOKUP, topLevel: false };
    if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === current &&
      ts.isObjectLiteralExpression(parent.parent) &&
      isDestructured(parent.parent)
    )
      return destructuredHolder(parent);
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent)
    )
      return bindingHolder(parent, current);
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      return parent.right === current ? assignedHolder(parent.left) : undefined;
    if (
      ts.isNewExpression(parent) &&
      ts.isArrayLiteralExpression(current) &&
      parent.arguments?.some((argument) => argument === current) === true
    ) {
      current = parent;
      continue;
    }
    if (isArrayFromCall(parent) && parent.arguments[0] === current) {
      current = parent;
      continue;
    }
    if (
      isArrayConstructorExpression(parent) &&
      parent.arguments?.some((argument) => argument === current) === true
    ) {
      current = parent;
      continue;
    }
    if (keepsValue(parent) || isBranch(parent, current)) {
      current = parent;
      continue;
    }
    return undefined;
  }
}
