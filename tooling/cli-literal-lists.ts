import ts from 'typescript';

import {
  isArrayConstructorCall,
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
  if (ts.isConditionalExpression(expression))
    return [
      ...propertyArrayElements(expression.whenTrue),
      ...propertyArrayElements(expression.whenFalse),
    ];
  if (
    ts.isBinaryExpression(expression) &&
    LOGICAL_OPERATORS.has(expression.operatorToken.kind)
  )
    return [
      ...propertyArrayElements(expression.left),
      ...propertyArrayElements(expression.right),
    ];
  if (!ts.isObjectLiteralExpression(expression)) return [];
  return expression.properties.flatMap(objectMemberLists);
}

function objectMemberLists(
  member: ts.ObjectLiteralElementLike,
): readonly ts.Expression[] {
  if (ts.isSpreadAssignment(member))
    return propertyArrayElements(member.expression);
  if (!ts.isPropertyAssignment(member)) return [];
  return [
    ...(arrayElements(member.initializer) ?? []),
    ...propertyArrayElements(member.initializer),
  ];
}

function arrayConstructorArguments(
  node: ts.Expression,
): readonly ts.Expression[] | undefined {
  if (!isArrayConstructorCall(node)) return undefined;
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
