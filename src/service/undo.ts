import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { isOutside, runGit, ServiceError, sha1 } from './git.ts';

// The host refuses to copy more than 32,000 characters.
const MAX_COPIED = 32_000;

const undoRecord = z.object({
  id: z.string(),
  viewId: z.string(),
  path: z.string(),
  /** The file around the discard, in base64. */
  before: z.string(),
  after: z.string(),
  /** The lines the discard took out, for when they cannot be put back. */
  removed: z.string(),
});
type UndoRecord = z.infer<typeof undoRecord>;

export function dataFolder(name: 'undo' | 'cleanup' = 'undo'): string {
  const folder = process.env.OPENCHAMBER_SERVICE_DATA_DIR;
  if (!folder) throw new Error('OPENCHAMBER_SERVICE_DATA_DIR must be set');
  return join(folder, name);
}

// On disk, because the host stops the service while a panel is only hidden.
const recordFile = (root: string) => join(dataFolder(), `${sha1(Buffer.from(root))}.json`);

export async function readUndo(root: string): Promise<UndoRecord | null> {
  const content = await readFile(recordFile(root), 'utf8').catch(() => null);
  return content === null ? null : undoRecord.parse(JSON.parse(content));
}

export async function saveUndo(root: string, record: UndoRecord): Promise<void> {
  await mkdir(dataFolder(), { recursive: true });
  await writeFile(recordFile(root), JSON.stringify(record), { mode: 0o600 });
}

export function clearUndo(root: string): Promise<void> {
  return rm(recordFile(root), { force: true });
}

/** Puts a discarded block back into the file as it is now, keeping edits made since. */
export async function undoDiscard(root: string, { id }: { id: string }): Promise<void> {
  const record = await readUndo(root);
  if (record?.id !== id) throw new ServiceError('STALE', 'this discard can no longer be undone');
  const file = join(root, record.path);
  // Writing would go through a link that replaced the file, to a file that may be outside the repository.
  const isPlain = (await lstat(file).catch(() => null))?.isFile() && !(await isOutside(root, record.path));
  const current = isPlain ? await readFile(file) : null;
  const merged = current && (await merge(current, record));
  if (!merged) {
    throw new ServiceError('UNDO_CONFLICT', `${record.path} changed, so the block cannot be put back`, await copyText(record));
  }
  await writeFile(file, merged);
  await clearUndo(root);
}

async function merge(current: Buffer, { before, after }: UndoRecord): Promise<Buffer | null> {
  const folder = await mkdtemp(join(dataFolder(), 'merge-'));
  try {
    await writeFile(join(folder, 'current'), current);
    await writeFile(join(folder, 'after'), Buffer.from(after, 'base64'));
    await writeFile(join(folder, 'before'), Buffer.from(before, 'base64'));
    const { code, stdout } = await runGit(folder, ['merge-file', '-p', 'current', 'after', 'before']);
    return code === 0 ? stdout : null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function copyText({ id, removed }: UndoRecord): Promise<string> {
  if (removed.length <= MAX_COPIED) return removed;
  const file = join(dataFolder(), `removed-${sha1(Buffer.from(id))}.txt`);
  await writeFile(file, removed, { mode: 0o600 });
  return file;
}
