// Serves the panel with a stand-in host, and passes its requests to the built service running on Node.
import { join } from 'node:path';
import { startService } from '../service/harness.ts';

const port = Number(process.env.HARNESS_PORT ?? 4179);
const root = join(import.meta.dirname, '../..');

const bundle = await Bun.build({ entrypoints: [join(import.meta.dirname, 'main.tsx')], target: 'browser', format: 'iife' });
const script = bundle.outputs[0];
if (!script) throw new AggregateError(bundle.logs, 'failed to build the harness');

const service = await startService();
process.on('SIGTERM', () => {
  service.stop();
  process.exit();
});

const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/harness.js"></script>`;

Bun.serve({
  port,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return html(page);
    // The panel inside a sandboxed frame, as OpenChamber holds it.
    if (url.pathname === '/framed') {
      return html(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;height:100%;overflow:hidden}</style><body><div data-testid="host-pane" style="height:100%"><iframe sandbox="allow-scripts" src="/${url.search}" style="width:100%;height:100%;border:0"></iframe></div>`,
      );
    }
    if (url.pathname === '/harness.js') return new Response(script, { headers: { 'content-type': 'text/javascript' } });
    if (url.pathname === '/style.css') return new Response(Bun.file(join(root, 'panel/style.css')));
    if (url.pathname.startsWith('/service/')) {
      const answer = await service.post(url.pathname.slice('/service'.length), await request.json());
      // The host hands the service's status to the panel as data, not as a failed load.
      return Response.json(
        { status: answer.status, body: JSON.stringify(answer.body) },
        { headers: { 'access-control-allow-origin': '*' } },
      );
    }
    return new Response('not found', { status: 404 });
  },
});
