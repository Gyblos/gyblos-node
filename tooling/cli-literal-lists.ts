import ts from 'typescript';

import {
  isArrayFromCall,
  LOGICAL_OPERATORS,
  unwrapOperand,
} from './cli-literal-holder';

export function arrayElements(
  node: ts.Expression,
): readonly ts.Expression[] | undefined {
  const expression = unwrapOperand(node);
  if (ts.isArrayLiteralExpression(expression))
    return expression.elements.flatMap(elementValues);
  if (ts.isConditionalExpression(expression))
    return [
      ...(arrayElements(expression.whenTrue) ?? []),
      ...(arrayElements(expression.whenFalse) ?? []),
    ];
  if (
    ts.isBinaryExpression(expression) &&
    LOGICAL_OPERATORS.has(expression.operatorToken.kind)
  )
    return [
      ...(arrayElements(expression.left) ?? []),
      ...(arrayElements(expression.right) ?? []),
    ];
  const constructed = arrayConstructorArguments(expression);
  if (constructed !== undefined) return constructed.flatMap(elementValues);
  const argument = listArgument(expression);
  return argument === undefined ? undefined : arrayElements(argument);
}

export function propertyArrayElements(
  node: ts.Expression,
): readonly ts.Expression[] {
  const expression = unwrapOperand(node);
  if (!ts.isObjectLiteralExpression(expression)) return [];
  return expression.properties.flatMap((property) =>
    ts.isPropertyAssignment(property)
      ? (arrayElements(property.initializer) ?? [])
      : [],
  );
}

function arrayConstructorArguments(
  node: ts.Expression,
): readonly ts.Expression[] | undefined {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return undefined;
  const target =
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'of'
      ? node.expression.expression
      : node.expression;
  if (!ts.isIdentifier(target) || target.text !== 'Array') return undefined;
  return node.arguments ?? [];
}

function listArgument(expression: ts.Expression): ts.Expression | undefined {
  if (ts.isNewExpression(expression)) return (expression.arguments ?? [])[0];
  return isArrayFromCall(expression) ? expression.arguments[0] : undefined;
}

function elementValues(element: ts.Expression): readonly ts.Expression[] {
  if (ts.isSpreadElement(element))
    return arrayElements(element.expression) ?? [];
  return branchValues(element);
}

function branchValues(node: ts.Expression): readonly ts.Expression[] {
  const expression = unwrapOperand(node);
  if (ts.isConditionalExpression(expression))
    return [
      ...branchValues(expression.whenTrue),
      ...branchValues(expression.whenFalse),
    ];
  if (
    ts.isBinaryExpression(expression) &&
    LOGICAL_OPERATORS.has(expression.operatorToken.kind)
  )
    return [
      ...branchValues(expression.left),
      ...branchValues(expression.right),
    ];
  return [expression];
}
