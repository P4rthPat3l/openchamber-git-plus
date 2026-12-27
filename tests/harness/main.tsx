// A stand-in for OpenChamber: the real panel, with host calls answered in the page.
import { HostRequestError } from '@openchamber/sdk';
import type { ComposeRequest, GenerateRequest, GuestSessionActivity, GuestSessionsSnapshot, HostRequestErrorCode, HostThemeTokens, JsonValue, PromptRequest } from '@openchamber/sdk';
import { createRoot } from 'react-dom/client';
import { App } from '../../src/panel/App.tsx';
import type { Host } from '../../src/panel/service.ts';

declare global {
  interface Window {
    harness: {
      setDirectory: (directory: string | null) => void;
      stored: Map<string, JsonValue>;
      clipboard: string[];
      toasts: string[];
      opened: string[];
      composed: ComposeRequest[];
      /** What was sent to the open chat, or why that fails. */
      sent: PromptRequest[];
      promptFailure: HostRequestErrorCode | null;
      sessions: string[];
      prompts: GenerateRequest[];
      /** What the next generate answers. An error makes it fail. */
      generated: string | Error | ((request: GenerateRequest) => string);
      /** The number on the rail icon. */
      badge: number | null;
      setActivity: (activity: GuestSessionActivity) => void;
      /** Change the host language tag, as the Settings page does. */
      setLocale: (locale: string) => void;
    };
  }
}

const shared = {
  font: 'Inter, system-ui, sans-serif',
  mono: 'ui-monospace, "JetBrains Mono", monospace',
  radius: '8px',
  // OpenChamber's phone shell sets its body text to 1rem (16px) and passes that as the frame root.
  fontSize: window.matchMedia('(pointer: coarse)').matches ? '16px' : '14px',
  primary: '#da7c47',
  success: '#76ad4f',
  warning: '#c67f13',
  error: '#da5b4a',
  info: '#479cb1',
  primaryForeground: '#ffffff',
};
const themes: Record<'dark' | 'light', HostThemeTokens> = {
  dark: {
    ...shared,
    background: '#120f0e',
    subtle: '#171616',
    elevated: '#1b1918',
    elevatedForeground: '#dbd7cc',
    mutedSurface: '#1b1918',
    foreground: '#dbd7cc',
    muted: '#9a978d',
    border: '#242323bf',
    hover: '#ffffff0f',
    active: '#ffffff1a',
    selection: '#c8c6c52b',
    selectionForeground: '#dbd7cc',
    focus: '#da7c47',
    primaryText: '#e7a071',
    successText: '#98c77b',
    warningText: '#d9a23f',
    errorText: '#e88b7f',
    infoText: '#63b4c9',
    syntaxKeyword: '#34983a',
    syntaxString: '#d58373',
    syntaxNumber: '#279e93',
    syntaxFunction: '#78a952',
    syntaxVariable: '#c69457',
    syntaxOperator: '#da6b6d',
    syntaxType: '#479cb1',
    syntaxComment: '#7d917d',
  },
  light: {
    ...shared,
    background: '#fdfcf9',
    subtle: '#f5f3ee',
    elevated: '#ffffff',
    elevatedForeground: '#22201d',
    mutedSurface: '#efece5',
    foreground: '#22201d',
    muted: '#6d6a62',
    border: '#e2ded5',
    hover: '#0000000a',
    active: '#00000014',
    selection: '#0000001a',
    selectionForeground: '#22201d',
    focus: '#b85c2a',
    primaryText: '#a34f1f',
    successText: '#3f7a1f',
    warningText: '#8a5a00',
    errorText: '#b3382a',
    infoText: '#1d6f85',
    syntaxKeyword: '#15764e',
    syntaxString: '#c25f4b',
    syntaxNumber: '#177b8f',
    syntaxFunction: '#4e8b18',
    syntaxVariable: '#bb782a',
    syntaxOperator: '#b94d50',
    syntaxType: '#0e8294',
    syntaxComment: '#6c826c',
  },
};

const params = new URLSearchParams(location.search);
const mode = params.get('theme') === 'light' ? 'light' : 'dark';
const listeners = new Set<(directory: string | null) => void>();
const view = params.get('view');
const stored = new Map<string, JsonValue>(view ? [['view', JSON.parse(view)]] : []);
if (params.has('autofetch')) stored.set('auto-fetch', true);
let directory = params.get('dir');
let locale = params.get('locale') ?? 'en';
// A sandboxed frame has an opaque origin and no storage. Elsewhere the drafts survive a reload, as in OpenChamber.
const session = window.origin === 'null' ? undefined : window.sessionStorage;
for (const [key, value] of Object.entries(session ?? {})) stored.set(key, JSON.parse(String(value)));

// `agent` is the activity of a session in the folder's project. Without it there is no project.
let activity = params.get('agent');
const sessionListeners = new Set<() => void>();
const localeListeners = new Set<(locale: string) => void>();
const isActivity = (value: string): value is GuestSessionActivity =>
  ['unknown', 'idle', 'running', 'retrying', 'waiting-permission', 'waiting-question'].includes(value);

window.harness = {
  stored,
  clipboard: [],
  toasts: [],
  opened: [],
  composed: [],
  sent: [],
  promptFailure: null,
  sessions: [],
  prompts: [],
  generated: 'feat: generated message',
  badge: null,
  setActivity: (next) => {
    activity = next;
    for (const listener of sessionListeners) listener();
  },
  setLocale: (next) => {
    locale = next;
    for (const listener of localeListeners) listener(next);
  },
  setDirectory: (next) => {
    directory = next;
    for (const listener of listeners) listener(next);
  },
};

const host: Host = {
  onReady: (listener) => {
    listener({
      theme: { mode, tokens: themes[mode] },
      locale,
      directory,
      session: null,
      surface: 'panel',
      connection: { connected: false, account: '' },
      settings: {},
      item: null,
    });
    return () => {};
  },
  onDirectory: (listener) => {
    listeners.add(listener);
    listener(directory);
    return () => listeners.delete(listener);
  },
  onLocale: (listener) => {
    localeListeners.add(listener);
    listener(locale);
    return () => localeListeners.delete(listener);
  },
  serviceRequest: async ({ path, body }) => {
    // `location.href` still works inside a sandboxed frame, where the origin is opaque.
    const response = await fetch(new URL(`/service${path}`, location.href), { method: 'POST', body });
    return response.json();
  },
  storage: {
    get: async (key) => stored.get(key),
    set: async (key, value) => {
      stored.set(key, value);
      session?.setItem(key, JSON.stringify(value));
    },
  },
  onSession: (listener) => {
    listener(params.has('busy') ? { id: 's', title: 'Chat', busy: true } : null);
    return () => {};
  },
  listProjects: async () => ({
    kind: 'projects',
    state: 'ready',
    projects: activity && directory ? [{ id: 'p', name: 'project', directory }] : [],
  }),
  listWorktrees: async (projectId) => ({ kind: 'worktrees', projectId, state: 'ready', worktrees: [] }),
  onSessions: async (projectId, listener) => {
    const send = () => {
      const current = activity && isActivity(activity) ? activity : 'idle';
      const snapshot: GuestSessionsSnapshot = {
        kind: 'sessions',
        projectId,
        state: 'ready',
        coverage: [],
        sessions: [
          {
            id: 's',
            title: 'Agent',
            projectId,
            directory: directory ?? '',
            parentId: null,
            createdAt: 0,
            updatedAt: 0,
            archivedAt: null,
            worktree: null,
            activity: current,
            outcome: null,
            items: [],
          },
        ],
      };
      listener(snapshot);
    };
    sessionListeners.add(send);
    send();
    return () => sessionListeners.delete(send);
  },
  compose: async (request) => {
    window.harness.composed.push(request);
  },
  prompt: async (request) => {
    if (window.harness.promptFailure) throw new HostRequestError(window.harness.promptFailure, 'refused');
    window.harness.sent.push(request);
    return { sent: 'sent' };
  },
  openSession: async (id) => {
    window.harness.sessions.push(id);
  },
  generate: async (request) => {
    window.harness.prompts.push(request);
    const { generated } = window.harness;
    if (generated instanceof Error) throw generated;
    return { text: typeof generated === 'function' ? generated(request) : generated };
  },
  setBadge: async (count) => {
    window.harness.badge = count;
  },
  openUrl: async (url) => {
    window.harness.opened.push(url);
  },
  writeClipboard: async (text) => {
    window.harness.clipboard.push(text);
  },
  toast: async ({ message }) => {
    window.harness.toasts.push(message);
  },
};

const container = document.getElementById('root');
if (container) createRoot(container).render(<App host={host} />);
