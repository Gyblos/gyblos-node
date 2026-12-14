import { CheckSquare, Square } from '@phosphor-icons/react';
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  type ComponentProps,
  type ReactNode,
} from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { desktopLinkUrl } from '../links/handlers';
import { DESKTOP_LINK } from '../links/model';
import { codeLanguageFromName, type CodeLanguage } from './code-highlight';
import { CodeBlock } from './CodeBlock';
import { DataCell, TableRow } from './DataTable';
import { stabilizeStreamingMarkdown } from './markdown-stream';
import { ScrollTable } from './ScrollTable';

type HastElement = NonNullable<ExtraProps['node']>;
type HastChild = HastElement['children'][number];

const LANGUAGE_CLASS = 'language-';
const REMARK_PLUGINS = [remarkGfm];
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
  return node.type === 'element' ? node.children.map(textOf).join('') : '';
}

function codeLanguage(pre: HastElement | undefined): CodeLanguage {
  const classes = childElements(pre)[0]?.properties.className;
  const name = Array.isArray(classes)
    ? classes.map(String).find((value) => value.startsWith(LANGUAGE_CLASS))
    : undefined;
  return codeLanguageFromName(name?.slice(LANGUAGE_CLASS.length) ?? '');
}

function AnswerLink({ href, children }: ComponentProps<'a'>) {
  const url = desktopLinkUrl(DESKTOP_LINK.EXTERNAL, href, null);
  if (url === null) return <span>{children}</span>;
  return (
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
        caption="Answer table"
        headings={headings}
        regionLabel="Answer table"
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

export function MessageText({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className="reply-text">
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        skipHtml
        components={ANSWER_COMPONENTS}
      >
        {streaming ? stabilizeStreamingMarkdown(text) : text}
      </Markdown>
    </div>
  );
}
