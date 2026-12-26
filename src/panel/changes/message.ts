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

/** Writes a commit message with the Small Model. When the staged diffs are too long for it, it first chooses which to read. */
export async function generateMessage(host: Host, repos: Repo[]): Promise<string> {
  const files: StagedFile[] = [];
  for (const { name, state } of repos) {
    const answer = await post<PromptAnswer>(host, '/prompt', { repo: state.root });
    files.push(...answer.files.map((file) => (repos.length > 1 ? { ...file, name: `${name}/${file.name}` } : file)));
  }
  const list = files.map(({ name, size }, index) => `${index + 1}. ${name} (diff of ${size} characters)`).join('\n');
  const isWhole = files.reduce((total, { name, size }) => total + name.length + size, 0) <= MAX_DIFFS;
  const read = isWhole ? files : await chooseFiles(host, files, list);
  const prompt = `${isWhole ? '' : `All staged files:\n${list.slice(0, MAX_LIST)}\n\nDiffs of the most important ones:\n`}${shareRoom(read)}`;
  const { text } = await host.generate({ prompt: prompt.slice(0, MAX_PROMPT), system: writePrompt(), maxOutputTokens: 500 });
  return text.trim();
}

async function chooseFiles(host: Host, files: StagedFile[], list: string): Promise<StagedFile[]> {
  const { text } = await host.generate({ prompt: list.slice(0, MAX_PROMPT), system: CHOOSE, maxOutputTokens: 500 });
  const chosen = [...new Set(text.match(/\d+/g))].flatMap((number) => files[Number(number) - 1] ?? []);
  // An answer without a usable number still gets a message, from the files that fit best.
  const read = chosen.length > 0 ? chosen : files.toSorted((a, b) => a.size - b.size);
  return read.slice(0, MAX_READ);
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
