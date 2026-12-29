import type { GenerateRequest } from '@openchamber/sdk';
import type { PromptAnswer } from '../../contract.ts';
import { LOCALE_NAMES } from '../../i18n/locale.ts';
import { getPanelLocale } from '../i18n.ts';
import { post, type Host } from '../service.ts';
import type { Repo } from './rows.ts';

// The most `host.generate` takes.
const MAX_PROMPT = 64_000;
// The rest is for the list of files and the line above each diff.
const MAX_DIFFS = 50_000;
const MAX_LIST = 8_000;
// More files than this leave too little room for each.
const MAX_READ = 40;

const writePrompt = () => `Write one high-quality Conventional Commit message for this staged diff. Write the summary and body in ${LOCALE_NAMES[getPanelLocale()]}.

Rules:
- Use the title format \`type(scope): imperative summary\`. Always include a scope, even if past commits do not.
- Prefer one of these types: feat, fix, refactor, chore, docs, test, perf, style, ci, build.
- Keep the title concise, specific, and useful in a changelog.
- Add a short body explaining why the change was made and what behavior or configuration it affects. Do not describe the change file by file.
- Do not include trailers.
- Answer with the commit message only, with no prose, markdown, or code fences.`;

const CHOOSE = `These files are staged for one commit, and their diffs are too long to read in full. Choose the ones to read before writing the commit message.

Rules:
- Choose the files that show what changed and why, the most important first, at most ${MAX_READ}.
- Leave out generated, minified, vendored and lock files, unless nothing else changed.
- Answer with the numbers of the files only, separated by commas.`;

type StagedFile = PromptAnswer['files'][number];
export type RepoPrompt = { name: string; root: string };

/** The staged files of the repositories, named with their repository when there are several. */
export async function readStagedFiles(host: Host, repos: RepoPrompt[]): Promise<StagedFile[]> {
  const files: StagedFile[] = [];
  for (const { name, root } of repos) {
    const answer = await post<PromptAnswer>(host, '/prompt', { repo: root });
    files.push(...answer.files.map((file) => (repos.length > 1 ? { ...file, name: `${name}/${file.name}` } : file)));
  }
  return files;
}

const fileList = (files: StagedFile[]) =>
  files.map(({ name, size }, index) => `${index + 1}. ${name} (diff of ${size} characters)`).join('\n');

/** Whether all the staged diffs fit in one message request. */
export const isWholeMessage = (files: StagedFile[]) =>
  files.reduce((total, { name, size }) => total + name.length + size, 0) <= MAX_DIFFS;

/** The request that chooses which files to read when their diffs do not all fit. */
export function chooseRequest(files: StagedFile[]): GenerateRequest {
  return { prompt: fileList(files).slice(0, MAX_PROMPT), system: CHOOSE, maxOutputTokens: 500 };
}

/** The request that writes the message. `choice` is the answer to `chooseRequest`, when one was needed. */
export function messageRequest(files: StagedFile[], choice?: string): GenerateRequest {
  const isWhole = isWholeMessage(files);
  const list = fileList(files);
  const read = isWhole ? files : chooseFiles(files, choice ?? '');
  const prompt = `${isWhole ? '' : `All staged files:\n${list.slice(0, MAX_LIST)}\n\nDiffs of the most important ones:\n`}${shareRoom(read)}`;
  return { prompt: prompt.slice(0, MAX_PROMPT), system: writePrompt(), maxOutputTokens: 500 };
}

function chooseFiles(files: StagedFile[], answer: string): StagedFile[] {
  const chosen = [...new Set(answer.match(/\d+/g))].flatMap((number) => files[Number(number) - 1] ?? []);
  // An answer without a usable number still gets a message, from the files that fit best.
  const read = chosen.length > 0 ? chosen : files.toSorted((a, b) => a.size - b.size);
  return read.slice(0, MAX_READ);
}

/** Writes a commit message with the Small Model. When the staged diffs are too long for it, it first chooses which to read. */
export async function generateMessage(host: Host, repos: Repo[]): Promise<string> {
  const files = await readStagedFiles(host, repos.map(({ name, state }) => ({ name, root: state.root })));
  if (isWholeMessage(files)) {
    const { text } = await host.generate(messageRequest(files));
    return text.trim();
  }
  const { text: choice } = await host.generate(chooseRequest(files));
  const { text } = await host.generate(messageRequest(files, choice));
  return text.trim();
}

/** Derives the branch name of a new-branch commit from its message title. */
export function branchNameFromMessage(message: string): string {
  const title = message.split(/\r?\n/).find((line) => line.trim() !== '')?.trim() ?? '';
  const match = /^([A-Za-z][A-Za-z0-9-]*)(?:\(([^)]*)\))?:\s*(.+)$/.exec(title);
  const type = (match?.[1] ?? 'work').toLowerCase().slice(0, 20).replace(/-+$/, '') || 'work';
  const source = match ? [match[2] ?? '', match[3] ?? ''].join(' ') : title;
  const slug = source
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  const room = Math.max(1, 60 - type.length - 1);
  let description = slug;
  if (description.length > room) {
    description = description.slice(0, room);
    const cut = description.lastIndexOf('-');
    if (cut > 0) description = description.slice(0, cut);
  }
  description = description.replace(/-+$/, '') || 'change';
  return `${type}/${description}`;
}

/** Gives each diff an equal part of the room, and what a short one leaves over to the longer ones. */
function shareRoom(files: StagedFile[]): string {
  let room = MAX_DIFFS;
  const parts = new Map<StagedFile, string>();
  for (const [index, file] of files.toSorted((a, b) => a.diff.length - b.diff.length).entries()) {
    const part = file.diff.slice(0, Math.floor(room / (files.length - index)));
    room -= part.length;
    parts.set(file, `${file.name}${part.length < file.size ? `, the first ${part.length} of ${file.size} characters` : ''}:\n${part}`);
  }
  return files.map((file) => parts.get(file)).join('\n');
}
