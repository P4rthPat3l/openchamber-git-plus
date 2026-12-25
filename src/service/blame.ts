import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { BlameAnswer, BlameCommit, BlameRequest } from '../contract.ts';
import { MAX_ANSWER_BYTES, MAX_SIDE_BYTES } from './diff.ts';
import { git } from './git.ts';
import { isBinary } from './state.ts';

export async function readBlame(root: string, { path, oid }: BlameRequest): Promise<BlameAnswer> {
  const size = oid ? await blobSize(root, oid, path) : await fileSize(join(root, path));
  if (size === null) return { kind: 'not-a-file' };
  if (size > MAX_SIDE_BYTES) return { kind: 'too-large' };

  const args = ['-c', 'core.quotePath=false', 'blame', '--porcelain', '--no-textconv'];
  const output = await git(root, [...args, ...(oid ? [oid] : []), '--', path]);
  const answer = parseBlame(output.toString('utf8'));
  // Git blames a binary file line by line too.
  if (isBinary(Buffer.from(answer.lines.slice(0, 100).map(({ text }) => text).join('\n')))) return { kind: 'binary', bytes: size };
  // The host refuses an answer above its limit.
  return Buffer.byteLength(JSON.stringify(answer)) > MAX_ANSWER_BYTES ? { kind: 'too-large' } : answer;
}

/** The size of the file on disk, or null for a folder. A link is its target, which is short. */
async function fileSize(file: string): Promise<number | null> {
  // A file that is gone is left to Git, which says so.
  const info = await lstat(file).catch(() => null);
  if (info?.isDirectory()) return null;
  return info?.size ?? 0;
}

async function blobSize(root: string, oid: string, path: string): Promise<number | null> {
  const [, type, , size] = (await git(root, ['ls-tree', '-z', '-l', oid, '--', path])).toString('utf8').split(/\s+/);
  return type === 'blob' ? Number(size) : null;
}

const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

/** Git quotes a name with a quote, backslash, tab or line break in it, in the way of a C string. */
function unquote(name: string): string {
  if (!name.startsWith('"')) return name;
  const parts = name.slice(1, -1).match(/\\[0-7]{3}|\\.|[^\\]+/g) ?? [];
  return Buffer.concat(
    parts.map((part) => {
      if (!part.startsWith('\\')) return Buffer.from(part);
      const code = part.slice(1);
      return Buffer.from([code.length === 3 ? Number.parseInt(code, 8) : (ESCAPES[code] ?? code.charCodeAt(0))]);
    }),
  ).toString('utf8');
}

/**
 * Reads `blame --porcelain`: for each line a header, what is new about its commit, and the line after a tab.
 * A commit is described once, and its file names again where it has the file under another one.
 */
function parseBlame(output: string): Extract<BlameAnswer, { kind: 'text' }> {
  const commits: BlameCommit[] = [];
  const lines: { text: string; commit: number }[] = [];
  const latest = new Map<string, number>();
  let oid = '';
  let fields = new Map<string, string>();
  for (const line of output.split('\n')) {
    if (line.startsWith('\t')) {
      const known = latest.get(oid);
      const filename = fields.get('filename');
      if (filename !== undefined) {
        const seen = known === undefined ? undefined : commits[known];
        const previous = fields.get('previous');
        latest.set(oid, commits.length);
        commits.push({
          oid: /^0+$/.test(oid) ? null : oid,
          author: fields.get('author') ?? seen?.author ?? '',
          time: fields.has('author-time') ? Number(fields.get('author-time')) : (seen?.time ?? 0),
          subject: fields.get('summary') ?? seen?.subject ?? '',
          path: unquote(filename),
          // `previous` is the commit and the name the file had in it.
          ...(previous ? { previousPath: unquote(previous.slice(previous.indexOf(' ') + 1)) } : {}),
        });
      }
      lines.push({ text: line.slice(1).replace(/\r$/, ''), commit: latest.get(oid) ?? 0 });
      fields = new Map();
      oid = '';
    } else if (!oid) {
      oid = line.slice(0, line.indexOf(' '));
    } else {
      const space = line.indexOf(' ');
      fields.set(line.slice(0, space), line.slice(space + 1));
    }
  }
  return { kind: 'text', commits, lines };
}
