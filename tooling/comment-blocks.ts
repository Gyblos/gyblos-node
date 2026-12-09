export type CommentBlock = {
  startLine: number;
  endLine: number;
  comments: number;
  marker: string;
  text: string;
};

export function commentBlocks(_text: string, _path: string): CommentBlock[] {
  return [];
}
