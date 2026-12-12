import ts from 'typescript';

import {
  isArrayConstructorExpression,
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
  const branches = branchOperands(expression);
  if (branches !== undefined)
    return branches.flatMap((branch) => arrayElements(branch) ?? []);
  const constructed = arrayConstructorArguments(expression);
  if (constructed !== undefined) return constructed.flatMap(elementValues);
  const argument = listArgument(expression);
  return argument === undefined ? undefined : arrayElements(argument);
}

export function propertyArrayElements(
  node: ts.Expression,
): readonly ts.Expression[] {
  const expression = unwrapOperand(node);
  const branches = branchOperands(expression);
  if (branches !== undefined)
    return branches.flatMap((branch) => propertyArrayElements(branch));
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
  if (!isArrayConstructorExpression(node)) return undefined;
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
  const branches = branchOperands(expression);
  if (branches === undefined) return [expression];
  return branches.flatMap((branch) => branchValues(branch));
}

function branchOperands(
  expression: ts.Expression,
): readonly ts.Expression[] | undefined {
  if (ts.isConditionalExpression(expression))
    return [expression.whenTrue, expression.whenFalse];
  if (
    ts.isBinaryExpression(expression) &&
    LOGICAL_OPERATORS.has(expression.operatorToken.kind)
  )
    return [expression.left, expression.right];
  return undefined;
}
