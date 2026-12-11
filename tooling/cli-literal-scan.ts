import ts from 'typescript';

import {
  heldBy,
  isStringNode,
  LOOKUP_METHODS,
  unwrapExpression,
  type StringNode,
} from './cli-literal-holder';

export interface LiteralOwner {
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

const ARGV_ROOTS: ReadonlySet<string> = new Set([
  'args',
  'argv',
  'rest',
  'positionals',
]);
const DERIVED_ARGV_METHODS: ReadonlySet<string> = new Set(['slice', 'at']);
const MATCH_METHODS: ReadonlySet<string> = new Set([
  'includes',
  'indexOf',
  'lastIndexOf',
  'has',
  'startsWith',
  'endsWith',
]);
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
  readonly hits: LiteralHit[];
  readonly reported: Set<number>;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const names: string[] = [];
  const elements: readonly ts.ArrayBindingElement[] = name.elements;
  for (const element of elements)
    if (ts.isBindingElement(element)) names.push(...bindingNames(element.name));
  return names;
}

function argvSide(node: ts.Expression, tracked: ReadonlySet<string>): boolean {
  const expression = unwrapExpression(node);
  if (ts.isIdentifier(expression))
    return ARGV_ROOTS.has(expression.text) || tracked.has(expression.text);
  if (ts.isPropertyAccessExpression(expression))
    return ARGV_ROOTS.has(expression.name.text);
  if (ts.isElementAccessExpression(expression))
    return argvSide(expression.expression, tracked);
  if (
    ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression)
  )
    return (
      DERIVED_ARGV_METHODS.has(expression.expression.name.text) &&
      argvSide(expression.expression.expression, tracked)
    );
  return false;
}

function callbackParameters(
  call: ts.CallExpression,
  tracked: Set<string>,
): void {
  if (
    !ts.isPropertyAccessExpression(call.expression) ||
    !argvSide(call.expression.expression, tracked)
  )
    return;
  for (const argument of call.arguments) {
    if (!ts.isArrowFunction(argument) && !ts.isFunctionExpression(argument))
      continue;
    const [parameter] = argument.parameters;
    if (parameter !== undefined && ts.isIdentifier(parameter.name))
      tracked.add(parameter.name.text);
  }
}

function collectArgvNames(node: ts.Node, tracked: Set<string>): void {
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer !== undefined &&
    argvSide(node.initializer, tracked)
  )
    for (const name of bindingNames(node.name)) tracked.add(name);
  else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(node.left) &&
    argvSide(node.right, tracked)
  )
    tracked.add(node.left.text);
  else if (ts.isCallExpression(node)) callbackParameters(node, tracked);
  ts.forEachChild(node, (child) => {
    collectArgvNames(child, tracked);
  });
}

function argvNames(sourceFile: ts.SourceFile): Set<string> {
  const tracked = new Set<string>();
  let size = -1;
  while (size !== tracked.size) {
    size = tracked.size;
    collectArgvNames(sourceFile, tracked);
  }
  return tracked;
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

function wordUse(state: ScanState, operand: ts.Expression): void {
  const literal = unwrapExpression(operand);
  if (isStringNode(literal) && state.words.has(literal.text))
    report(
      state,
      literal,
      literal.text,
      '',
      `'${literal.text}' is a command or argument word compared in code; compare the named constant from the table that owns it instead`,
    );
}

function argvUse(state: ScanState, operand: ts.Expression): void {
  const literal = unwrapExpression(operand);
  if (isStringNode(literal))
    report(
      state,
      literal,
      literal.text,
      '',
      `'${literal.text}' is matched against a command-line argument in code; dispatch through the table that owns it, or add a reviewed site`,
    );
}

function lookupLiterals(state: ScanState, receiver: ts.Expression): void {
  const inline = unwrapExpression(receiver);
  const [argument] = ts.isNewExpression(inline)
    ? (inline.arguments ?? [])
    : [inline];
  if (argument === undefined || !ts.isArrayLiteralExpression(argument)) return;
  for (const element of argument.elements) argvUse(state, element);
}

function argvArrayUse(state: ScanState, array: ts.ArrayLiteralExpression) {
  const first = array.elements[0];
  if (first === undefined) return;
  const literal = unwrapExpression(first);
  if (isStringNode(literal) && state.words.has(literal.text))
    report(
      state,
      literal,
      literal.text,
      '',
      `'${literal.text}' starts a command-line argument array in code; build it from the table that owns the word, or add a reviewed site`,
    );
}

function callUses(state: ScanState, call: ts.CallExpression): void {
  const [first, second] = call.arguments;
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) {
    const method = callee.name.text;
    if (LOOKUP_METHODS.has(method) && first !== undefined) {
      wordUse(state, first);
      if (argvSide(first, state.tracked))
        lookupLiterals(state, callee.expression);
    }
    if (method === 'hasOwn' && second !== undefined) wordUse(state, second);
    if (
      first !== undefined &&
      MATCH_METHODS.has(method) &&
      argvSide(callee.expression, state.tracked)
    )
      argvUse(state, first);
  }
  for (const argument of call.arguments)
    if (ts.isArrayLiteralExpression(argument)) argvArrayUse(state, argument);
}

function comparisonUses(state: ScanState, node: ts.BinaryExpression): void {
  wordUse(state, node.left);
  wordUse(state, node.right);
  if (argvSide(node.left, state.tracked)) argvUse(state, node.right);
  if (argvSide(node.right, state.tracked)) argvUse(state, node.left);
}

function switchUses(state: ScanState, node: ts.SwitchStatement): void {
  for (const clause of node.caseBlock.clauses)
    if (ts.isCaseClause(clause)) argvUse(state, clause.expression);
}

function declared(state: ScanState, literal: StringNode): void {
  if (!state.words.has(literal.text)) return;
  const holder = heldBy(literal);
  if (holder === undefined) return;
  if (
    state.owners.some(
      (owner) =>
        owner.file === state.path &&
        owner.name === holder.name &&
        holder.topLevel,
    )
  )
    return;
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
  )
    comparisonUses(state, node);
  else if (ts.isCaseClause(node)) wordUse(state, node.expression);
  else if (
    ts.isSwitchStatement(node) &&
    argvSide(node.expression, state.tracked)
  )
    switchUses(state, node);
  else if (ts.isCallExpression(node)) callUses(state, node);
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
    hits: [],
    reported: new Set(),
  };
  visit(state, sourceFile);
  return state.hits;
}
