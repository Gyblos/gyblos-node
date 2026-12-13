import ts from 'typescript';

import { argvNames, argvSide, initializersByName } from './cli-literal-argv';
import {
  heldBy,
  isStringNode,
  LOOKUP_METHODS,
  MATCH_METHODS,
  REFLECT_KEY_METHODS,
  REGISTER_METHODS,
  unwrapOperand,
  USE,
  type StringNode,
  type UseKind,
} from './cli-literal-holder';
import { arrayElements, propertyArrayElements } from './cli-literal-lists';
import { cliProgram, targetOf } from './cli-symbols';

interface LiteralOwner {
  readonly name: string;
  readonly file: string;
}

export interface LiteralHit {
  readonly path: string;
  readonly line: number;
  readonly text: string;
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
  readonly checker: ts.TypeChecker;
  readonly program: ts.Program;
  readonly words: ReadonlySet<string>;
  readonly owners: readonly LiteralOwner[];
  readonly tracked: ReadonlySet<string>;
  readonly initializers: ReadonlyMap<string, readonly ts.Expression[]>;
  readonly hits: LiteralHit[];
  readonly reported: Set<number>;
}

function isWord(words: ReadonlySet<string>, text: string): boolean {
  return (
    words.has(text) ||
    (/\s/.test(text) &&
      text
        .trim()
        .split(/\s+/)
        .every((part) => words.has(part)))
  );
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
  const text = state.sourceFile.text.split(/\r?\n/)[line]?.trim() ?? '';
  state.hits.push({
    text,
    path: state.path,
    line: line + 1,
    value,
    holder,
    message,
  });
}

function wordUse(
  state: ScanState,
  operand: ts.Expression,
  kind: UseKind,
): void {
  const literal = unwrapOperand(operand);
  if (isStringNode(literal) && isWord(state.words, literal.text))
    report(
      state,
      literal,
      literal.text,
      kind,
      `'${literal.text}' is a command or argument word used in code; compare or look it up through the table that owns it instead`,
    );
}

function stringsOf(
  state: ScanState,
  operand: ts.Expression,
  seen = new Set<ts.Expression>(),
): StringNode[] {
  const value = unwrapOperand(operand);
  if (seen.has(value)) return [];
  seen.add(value);
  if (isStringNode(value)) return [value];
  const key = ts.isElementAccessExpression(value)
    ? value.argumentExpression
    : value;
  const declaration = targetOf(state.checker, key)?.valueDeclaration;
  if (
    declaration &&
    (ts.isVariableDeclaration(declaration) ||
      ts.isPropertyAssignment(declaration)) &&
    declaration.initializer
  )
    return stringsOf(state, declaration.initializer, seen);
  return [];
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
        literal.getSourceFile() === state.sourceFile ? literal : operand,
        literal.text,
        kind,
        `'${literal.text}' is matched against a command-line argument in code; dispatch through the table that owns it, or add a reviewed site`,
      );
}

function lookupLiterals(state: ScanState, receiver: ts.Expression): void {
  const seen = new Set<string>();
  function resolveList(identifier: ts.Identifier): readonly ts.Expression[] {
    if (seen.has(identifier.text)) return [];
    seen.add(identifier.text);
    return (state.initializers.get(identifier.text) ?? []).flatMap(
      (initializer) => arrayElements(initializer, resolveList) ?? [],
    );
  }
  for (const element of arrayElements(receiver, resolveList) ?? [])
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
    if (isStringNode(literal) && isWord(state.words, literal.text))
      report(state, literal, literal.text, holder, message(literal.text));
  }
}

function argvArrayUse(state: ScanState, argument: ts.Expression): void {
  const elements = ts.isSpreadElement(argument)
    ? arrayElements(argument.expression)
    : arrayElements(argument);
  const listed = elements ?? [];
  const words = [
    ...listed,
    ...[argument, ...listed].flatMap((element) =>
      propertyArrayElements(element),
    ),
  ].filter((element) => !isHeldWord(element));
  reportWords(
    state,
    words,
    USE.ARGUMENT,
    (word) =>
      `'${word}' is a command or argument word in a command-line argument array; build it from the table that owns the word, or add a reviewed site`,
  );
}

function isHeldWord(element: ts.Expression): boolean {
  const literal = unwrapOperand(element);
  return isStringNode(literal) && heldBy(literal) !== undefined;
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
      (owner) =>
        state.program.getSourceFile(owner.file) === literal.getSourceFile() &&
        owner.name === holder.name,
    )
  );
}

function declared(state: ScanState, literal: StringNode): void {
  if (!isWord(state.words, literal.text)) return;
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
  program = cliProgram(new Map([[path, content]])),
): LiteralHit[] {
  const sourceFile = program.getSourceFile(path);
  if (!sourceFile) throw new Error(`Missing CLI source: ${path}`);
  const state: ScanState = {
    path,
    sourceFile,
    program,
    checker: program.getTypeChecker(),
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
