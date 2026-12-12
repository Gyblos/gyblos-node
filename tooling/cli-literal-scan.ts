import ts from 'typescript';

import { argvNames, argvSide, initializersByName } from './cli-literal-argv';
import {
  heldBy,
  isArrayFromCall,
  isStringNode,
  LOGICAL_OPERATORS,
  LOOKUP_METHODS,
  MATCH_METHODS,
  propertyKeyText,
  REFLECT_KEY_METHODS,
  REGISTER_METHODS,
  unwrapOperand,
  USE,
  type StringNode,
  type UseKind,
} from './cli-literal-holder';

interface LiteralOwner {
  readonly name: string;
  readonly file: string;
}

export interface LiteralHit {
  readonly path: string;
  readonly line: number;
  readonly value: string;
  readonly holder: string;
  readonly message: string;
}

const INLINE_LIST = 'an inline list';
const EQUALITY_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

interface ScanState {
  readonly path: string;
  readonly sourceFile: ts.SourceFile;
  readonly words: ReadonlySet<string>;
  readonly owners: readonly LiteralOwner[];
  readonly tracked: ReadonlySet<string>;
  readonly initializers: ReadonlyMap<string, readonly ts.Expression[]>;
  readonly hits: LiteralHit[];
  readonly reported: Set<number>;
}

export function parseIssue(path: string, content: string): string | undefined {
  const { diagnostics } = ts.transpileModule(content, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  });
  const first = diagnostics?.[0];
  if (first === undefined) return undefined;
  return `${path}: does not parse (${ts.flattenDiagnosticMessageText(first.messageText, ' ')}); the CLI literal check cannot read it`;
}

function report(
  state: ScanState,
  literal: ts.Node,
  value: string,
  holder: string,
  message: string,
): void {
  const start = literal.getStart(state.sourceFile);
  if (state.reported.has(start)) return;
  state.reported.add(start);
  const { line } = state.sourceFile.getLineAndCharacterOfPosition(start);
  state.hits.push({ path: state.path, line: line + 1, value, holder, message });
}

function wordUse(
  state: ScanState,
  operand: ts.Expression,
  kind: UseKind,
): void {
  const literal = unwrapOperand(operand);
  if (isStringNode(literal) && state.words.has(literal.text))
    report(
      state,
      literal,
      literal.text,
      kind,
      `'${literal.text}' is a command or argument word used in code; compare or look it up through the table that owns it instead`,
    );
}

function stringsOf(state: ScanState, operand: ts.Expression): StringNode[] {
  const value = unwrapOperand(operand);
  if (isStringNode(value)) return [value];
  if (ts.isIdentifier(value))
    return stringInitializers(state.initializers.get(value.text) ?? []);
  const member = memberOfConstant(value);
  if (member === undefined) return [];
  return objectsNamed(state, member.object).flatMap((object) =>
    object.properties.flatMap((property) =>
      ts.isPropertyAssignment(property) &&
      propertyKeyText(property.name) === member.name
        ? stringInitializers([property.initializer])
        : [],
    ),
  );
}

function memberOfConstant(
  value: ts.Expression,
): { readonly object: string; readonly name: string } | undefined {
  if (ts.isPropertyAccessExpression(value) && ts.isIdentifier(value.expression))
    return { object: value.expression.text, name: value.name.text };
  if (
    ts.isElementAccessExpression(value) &&
    ts.isIdentifier(value.expression) &&
    isStringNode(value.argumentExpression)
  )
    return {
      object: value.expression.text,
      name: value.argumentExpression.text,
    };
  return undefined;
}

function objectsNamed(
  state: ScanState,
  name: string,
): ts.ObjectLiteralExpression[] {
  return (state.initializers.get(name) ?? [])
    .map((initializer) => unwrapOperand(initializer))
    .filter(ts.isObjectLiteralExpression);
}

function stringInitializers(
  initializers: readonly ts.Expression[],
): StringNode[] {
  return initializers
    .map((initializer) => unwrapOperand(initializer))
    .filter(isStringNode);
}

function argvUse(
  state: ScanState,
  operand: ts.Expression,
  kind: UseKind,
): void {
  for (const literal of stringsOf(state, operand))
    if (!ownedHere(state, literal))
      report(
        state,
        literal,
        literal.text,
        kind,
        `'${literal.text}' is matched against a command-line argument in code; dispatch through the table that owns it, or add a reviewed site`,
      );
}

function arrayElements(
  node: ts.Expression,
): readonly ts.Expression[] | undefined {
  const expression = unwrapOperand(node);
  if (ts.isArrayLiteralExpression(expression))
    return expression.elements.flatMap(spreadElements);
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
  if (constructed !== undefined) return constructed.flatMap(spreadElements);
  const argument = listArgument(expression);
  return argument === undefined ? undefined : arrayElements(argument);
}

function arrayConstructorArguments(
  node: ts.Expression,
): readonly ts.Expression[] | undefined {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return undefined;
  if (!ts.isIdentifier(node.expression) || node.expression.text !== 'Array')
    return undefined;
  return node.arguments ?? [];
}

function listArgument(expression: ts.Expression): ts.Expression | undefined {
  if (ts.isNewExpression(expression)) return (expression.arguments ?? [])[0];
  return isArrayFromCall(expression) ? expression.arguments[0] : undefined;
}

function spreadElements(element: ts.Expression): readonly ts.Expression[] {
  if (!ts.isSpreadElement(element)) return [element];
  return arrayElements(element.expression) ?? [];
}

function lookupLiterals(state: ScanState, receiver: ts.Expression): void {
  const inline = unwrapOperand(receiver);
  const named = ts.isIdentifier(inline)
    ? (state.initializers.get(inline.text) ?? [])
    : [];
  for (const expression of [inline, ...named])
    for (const element of arrayElements(expression) ?? [])
      argvUse(state, element, USE.LOOKUP);
}

function reportWords(
  state: ScanState,
  elements: readonly ts.Expression[],
  holder: string,
  message: (word: string) => string,
): void {
  for (const element of elements) {
    const literal = unwrapOperand(element);
    if (isStringNode(literal) && state.words.has(literal.text))
      report(state, literal, literal.text, holder, message(literal.text));
  }
}

function argvArrayUse(state: ScanState, argument: ts.Expression): void {
  const elements = ts.isSpreadElement(argument)
    ? arrayElements(argument.expression)
    : arrayElements(argument);
  if (elements === undefined) return;
  reportWords(
    state,
    elements,
    USE.ARGUMENT,
    (word) =>
      `'${word}' is a command or argument word in a command-line argument array; build it from the table that owns the word, or add a reviewed site`,
  );
}

function matchUses(
  state: ScanState,
  receiver: ts.Expression,
  argument: ts.Expression,
): void {
  if (argvSide(receiver, state.tracked)) argvUse(state, argument, USE.LOOKUP);
  const literal = unwrapOperand(receiver);
  if (isStringNode(literal) && argvSide(argument, state.tracked))
    argvUse(state, literal, USE.LOOKUP);
}

function methodUses(
  state: ScanState,
  callee: ts.PropertyAccessExpression,
  first: ts.Expression | undefined,
  second: ts.Expression | undefined,
): void {
  const method = callee.name.text;
  if (LOOKUP_METHODS.has(method) && first !== undefined) {
    wordUse(state, first, USE.LOOKUP);
    if (argvSide(first, state.tracked))
      lookupLiterals(state, callee.expression);
  }
  if (REGISTER_METHODS.has(method) && first !== undefined)
    wordUse(state, first, USE.LOOKUP);
  if (method === 'hasOwnProperty' && first !== undefined)
    wordUse(state, first, USE.LOOKUP);
  if (method === 'hasOwn' && second !== undefined)
    wordUse(state, second, USE.LOOKUP);
  if (
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === 'Reflect' &&
    REFLECT_KEY_METHODS.has(method) &&
    second !== undefined
  )
    wordUse(state, second, USE.LOOKUP);
  if (first !== undefined && MATCH_METHODS.has(method))
    matchUses(state, callee.expression, first);
}

function callUses(state: ScanState, call: ts.CallExpression): void {
  const [first, second] = call.arguments;
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee))
    methodUses(state, callee, first, second);
  for (const argument of call.arguments) argvArrayUse(state, argument);
}

function constructorUses(
  state: ScanState,
  construction: ts.NewExpression,
): void {
  for (const argument of construction.arguments ?? [])
    argvArrayUse(state, argument);
}

function comparisonUses(state: ScanState, node: ts.BinaryExpression): void {
  wordUse(state, node.left, USE.COMPARISON);
  wordUse(state, node.right, USE.COMPARISON);
  if (argvSide(node.left, state.tracked))
    argvUse(state, node.right, USE.COMPARISON);
  if (argvSide(node.right, state.tracked))
    argvUse(state, node.left, USE.COMPARISON);
}

function switchUses(state: ScanState, node: ts.SwitchStatement): void {
  for (const clause of node.caseBlock.clauses)
    if (ts.isCaseClause(clause))
      argvUse(state, clause.expression, USE.COMPARISON);
}

function inlineListUses(state: ScanState, node: ts.Node): void {
  if (ts.isForOfStatement(node)) listWords(state, node.expression);
  else if (
    ts.isPropertyAccessExpression(node) &&
    !LOOKUP_METHODS.has(node.name.text)
  )
    listWords(state, node.expression);
}

function listWords(state: ScanState, expression: ts.Expression): void {
  const elements = arrayElements(expression);
  if (elements === undefined) return;
  reportWords(
    state,
    elements,
    INLINE_LIST,
    (word) =>
      `'${word}' is a command or argument word listed inline and used in code; build it from the table that owns the word, or add a reviewed site`,
  );
}

function ownedHere(state: ScanState, literal: StringNode): boolean {
  const holder = heldBy(literal);
  return (
    holder !== undefined &&
    holder.topLevel &&
    state.owners.some(
      (owner) => owner.file === state.path && owner.name === holder.name,
    )
  );
}

function declared(state: ScanState, literal: StringNode): void {
  if (!state.words.has(literal.text)) return;
  const holder = heldBy(literal);
  if (holder === undefined || ownedHere(state, literal)) return;
  report(
    state,
    literal,
    literal.text,
    holder.name,
    `'${literal.text}' is a command or argument word held in '${holder.name}' outside the table that owns it; reference the owner table or add a reviewed site`,
  );
}

function visit(state: ScanState, node: ts.Node): void {
  if (
    ts.isBinaryExpression(node) &&
    EQUALITY_OPERATORS.has(node.operatorToken.kind)
  ) {
    comparisonUses(state, node);
  } else if (ts.isCaseClause(node)) {
    wordUse(state, node.expression, USE.COMPARISON);
  } else if (
    ts.isSwitchStatement(node) &&
    argvSide(node.expression, state.tracked)
  ) {
    switchUses(state, node);
  } else if (ts.isCallExpression(node)) {
    callUses(state, node);
  } else if (ts.isNewExpression(node)) {
    constructorUses(state, node);
  } else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.InKeyword
  ) {
    wordUse(state, node.left, USE.LOOKUP);
  } else if (ts.isElementAccessExpression(node)) {
    wordUse(state, node.argumentExpression, USE.LOOKUP);
  }
  inlineListUses(state, node);
  if (isStringNode(node)) declared(state, node);
  ts.forEachChild(node, (child) => {
    visit(state, child);
  });
}

export function scanLiterals(
  path: string,
  content: string,
  words: ReadonlySet<string>,
  owners: readonly LiteralOwner[],
): LiteralHit[] {
  const sourceFile = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const state: ScanState = {
    path,
    sourceFile,
    words,
    owners,
    tracked: argvNames(sourceFile),
    initializers: initializersByName(sourceFile),
    hits: [],
    reported: new Set(),
  };
  visit(state, sourceFile);
  return state.hits;
}
