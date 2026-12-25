import { common, createLowlight } from 'lowlight';
import type { DiffRow } from '../../contract.ts';

// Colouring blocks the panel, and takes about 170 ms at this length.
const MAX_LENGTH = 500_000;

const lowlight = createLowlight(common);
lowlight.registerAlias({ xml: ['vue', 'svelte'] });

/** A piece of a line. `scope` holds highlight.js class names, which the style sheet colours. */
export type Token = { text: string; scope: string | undefined };
export type Tokens = ReadonlyMap<DiffRow, Token[]>;

/** The tokens of each row. Each side is read whole, as a comment or string can start far above a change. */
export function highlightRows(path: string, rows: DiffRow[]): Tokens {
  const tokens = new Map<DiffRow, Token[]>();
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const language = name.slice(name.lastIndexOf('.') + 1);
  if (!lowlight.registered(language)) return tokens;
  if (rows.reduce((length, row) => length + row.text.length, 0) > MAX_LENGTH) return tokens;

  // Unchanged rows are on both sides and keep the colours of the new one.
  for (const missing of ['new', 'old'] as const) {
    const side = rows.filter((row) => row.type !== missing);
    const lines = tokenLines(language, side.map((row) => row.text).join('\n'));
    side.forEach((row, index) => tokens.set(row, lines[index] ?? []));
  }
  return tokens;
}

type Node = ReturnType<typeof lowlight.highlight>['children'][number];

function tokenLines(language: string, code: string): Token[][] {
  let line: Token[] = [];
  const lines = [line];
  const visit = (node: Node, scope: string | undefined) => {
    if (node.type === 'element') {
      const names = node.properties.className;
      for (const child of node.children) visit(child, Array.isArray(names) ? names.join(' ') : scope);
    } else if (node.type === 'text') {
      node.value.split('\n').forEach((text, index) => {
        if (index > 0) lines.push((line = []));
        if (text) line.push({ text, scope });
      });
    }
  };
  for (const node of lowlight.highlight(language, code).children) visit(node, undefined);
  return lines;
}

/** The tokens between two positions of a line. */
export function sliceTokens(tokens: Token[], start: number, end: number): Token[] {
  let offset = 0;
  return tokens.flatMap(({ text, scope }) => {
    const part = text.slice(Math.max(0, start - offset), Math.max(0, end - offset));
    offset += text.length;
    return part ? [{ text: part, scope }] : [];
  });
}
