import type { Paragraph, PhrasingContent, Root, RootContent } from 'mdast';
import {
  Children,
  Component,
  createContext,
  isValidElement,
  memo,
  useContext,
  type ComponentProps,
  type ReactNode,
} from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { desktopLinkUrl, isLocalWebHost } from '../links/handlers';
import { DESKTOP_LINK } from '../links/model';
import { codeLanguageFromName, type CodeLanguage } from './code-highlight';
import { CodeBlock } from './CodeBlock';
import { DataCell, TableRow } from './DataTable';
import { CheckSquare, Square } from './Icons';
import { cachedMarkdownRender } from './markdown-cache';
import { stabilizeStreamingMarkdown } from './markdown-stream';
import { ScrollTable } from './ScrollTable';

type HastElement = NonNullable<ExtraProps['node']>;
type HastChild = HastElement['children'][number];
type MdastNode = Root | RootContent | PhrasingContent;

const LANGUAGE_CLASS = 'language-';
const FENCE_NAME = /^[\w-]*/;
const MAX_NODE_DEPTH = 256;
const MAX_MARKDOWN_LENGTH = 32768;
const MAX_STREAMING_LENGTH = 8192;
const MARKER_CHAIN = /(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+){128,}/;
const MARKER_RUN = /([*_`~])\1{127,}/;
const HOST_IN_TEXT =
  /(?:^|[^\p{L}\p{N}.-])((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?![\p{L}\p{N}-])/giu;
const ANSWER_TABLE_LABEL = 'Answer table';
const REMARK_PLUGINS = [remarkGfm, limitNesting];
const TableHeadings = createContext<readonly string[]>([]);

function childElements(node: HastElement | HastChild | undefined) {
  return node?.type === 'element'
    ? node.children.filter(
        (child): child is HastElement => child.type === 'element',
      )
    : [];
}

function textOf(node: HastChild | undefined): string {
  if (node === undefined) return '';
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return '';
  if (node.tagName === 'img') return String(node.properties.alt ?? '');
  return node.children.map(textOf).join('');
}

function codeLanguage(pre: HastElement | undefined): CodeLanguage {
  const classes = childElements(pre)[0]?.properties.className;
  const name = Array.isArray(classes)
    ? classes.map(String).find((value) => value.startsWith(LANGUAGE_CLASS))
    : undefined;
  return codeLanguageFromName(
    FENCE_NAME.exec(name?.slice(LANGUAGE_CLASS.length) ?? '')?.[0] ?? '',
  );
}

function namedHosts(text: string) {
  const plain = text
    .normalize('NFKC')
    .replace(/\u3002/g, '.')
    .replace(/[\p{Cf}\p{M}]/gu, '');
  return [...plain.matchAll(HOST_IN_TEXT)].map((match) =>
    (match[1] ?? '').toLowerCase().replace(/\.+$/, ''),
  );
}

function AnswerLink({
  href,
  children,
  node,
}: ComponentProps<'a'> & ExtraProps) {
  const url = desktopLinkUrl(DESKTOP_LINK.EXTERNAL, href, null);
  if (url === null) return <span>{children}</span>;
  const target = new URL(url).hostname.replace(/\.+$/, '');
  if (isLocalWebHost(target)) return <span>{children}</span>;
  const named = namedHosts(textOf(node));
  return (
    <>
      <a
        href={url}
        onClick={(event) => {
          event.preventDefault();
          void window.desktopLinks
            ?.open(DESKTOP_LINK.EXTERNAL, url)
            .catch(() => false);
        }}
      >
        {children}
      </a>
      {named.some((host) => host !== target) ? (
        <span className="link-target"> ({target})</span>
      ) : null}
    </>
  );
}

function AnswerImage({ alt }: ComponentProps<'img'>) {
  return alt ? <span>{alt}</span> : null;
}

function AnswerInput({ type, checked }: ComponentProps<'input'>) {
  if (type !== 'checkbox') return null;
  return (
    <>
      {checked ? (
        <CheckSquare size={14} aria-hidden="true" />
      ) : (
        <Square size={14} aria-hidden="true" />
      )}
      <span className="sr-only">{checked ? 'Done: ' : 'To do: '}</span>
    </>
  );
}

function AnswerCode({ node }: ComponentProps<'pre'> & ExtraProps) {
  return (
    <CodeBlock
      code={textOf(childElements(node)[0]).replace(/\n$/, '')}
      language={codeLanguage(node)}
    />
  );
}

function AnswerTable({ node, children }: ComponentProps<'table'> & ExtraProps) {
  const head = childElements(node).find((child) => child.tagName === 'thead');
  const headings = childElements(childElements(head)[0]).map(textOf);
  return (
    <TableHeadings.Provider value={headings}>
      <ScrollTable
        caption={ANSWER_TABLE_LABEL}
        headings={headings}
        regionLabel={ANSWER_TABLE_LABEL}
        resetKey="answer-table"
      >
        {children}
      </ScrollTable>
    </TableHeadings.Provider>
  );
}

function AnswerRow({ children }: ComponentProps<'tr'>) {
  const headings = useContext(TableHeadings);
  const cells = Children.toArray(children).filter(
    isValidElement<{ children?: ReactNode }>,
  );
  return (
    <TableRow>
      {cells.map((cell, index) => (
        <DataCell key={cell.key ?? index} label={headings[index] ?? ''}>
          {cell.props.children}
        </DataCell>
      ))}
    </TableRow>
  );
}

function AnswerBody({ children }: ComponentProps<'tbody'>) {
  return <>{children}</>;
}

const ANSWER_COMPONENTS: Components = {
  a: AnswerLink,
  h5: 'h4',
  h6: 'h4',
  img: AnswerImage,
  input: AnswerInput,
  pre: AnswerCode,
  table: AnswerTable,
  tbody: AnswerBody,
  thead: () => null,
  tr: AnswerRow,
};

function rendersAsMarkdown(source: string, streaming: boolean) {
  if (source.length > (streaming ? MAX_STREAMING_LENGTH : MAX_MARKDOWN_LENGTH))
    return false;
  return !(MARKER_CHAIN.test(source) || MARKER_RUN.test(source));
}

function deepestNode(root: MdastNode) {
  let deepest = 0;
  const pending: [MdastNode, number][] = [[root, 0]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [node, depth] = next;
    deepest = Math.max(deepest, depth);
    if ('children' in node)
      for (const child of node.children) pending.push([child, depth + 1]);
  }
  return deepest;
}

function limitNesting() {
  return (tree: Root, file: { toString(): string }) => {
    if (deepestNode(tree) <= MAX_NODE_DEPTH) return;
    const paragraph: Paragraph = {
      type: 'paragraph',
      children: [{ type: 'text', value: file.toString() }],
    };
    tree.children = [paragraph];
  };
}

class MarkdownBoundary extends Component<
  { text: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous: { text: string }) {
    if (this.state.failed && previous.text !== this.props.text)
      this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? <p>{this.props.text}</p> : this.props.children;
  }
}

function renderMarkdown(source: string) {
  return Markdown({
    children: source,
    remarkPlugins: REMARK_PLUGINS,
    components: ANSWER_COMPONENTS,
  });
}

const MarkdownContent = memo(function MarkdownContent({
  cacheKey,
  source,
  streaming,
}: {
  cacheKey?: object;
  source: string;
  streaming: boolean;
}) {
  return cacheKey
    ? cachedMarkdownRender(cacheKey, source, streaming, renderMarkdown)
    : renderMarkdown(source);
});

export function MessageText({
  text,
  streaming = false,
  cacheKey,
}: {
  text: string;
  streaming?: boolean;
  cacheKey?: object;
}) {
  const source = streaming ? stabilizeStreamingMarkdown(text) : text;
  if (!rendersAsMarkdown(source, streaming))
    return (
      <div className="reply-text">
        <p>{source}</p>
      </div>
    );
  return (
    <div className="reply-text">
      <MarkdownBoundary text={source}>
        <MarkdownContent
          cacheKey={cacheKey}
          source={source}
          streaming={streaming}
        />
      </MarkdownBoundary>
    </div>
  );
}
