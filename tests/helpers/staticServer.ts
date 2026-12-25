import { createServer, type Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

/**
 * A plain static file server for the static build (`out/`), in-process, so the test owns it and
 * nothing outside the test is started or stopped. It does what any static host does: files as
 * they are, `dir/` to `dir/index.html`, the 404 page otherwise. `tallyx-config.json` can be
 * swapped per test (the file an operator places next to index.html).
 */

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
};

export interface StaticSite {
  url: string;
  setConfig(config: unknown | null): void;
  close(): Promise<void>;
}

async function fileAt(root: string, path: string): Promise<string | null> {
  const safe = normalize(decodeURIComponent(path)).replace(/^(\.\.[/\\])+/, '');
  const candidates = [join(root, safe), join(root, safe, 'index.html'), join(root, `${safe}.html`)];
  for (const c of candidates) {
    if (!c.startsWith(root)) continue;
    try {
      if ((await stat(c)).isFile()) return c;
    } catch { /* next */ }
  }
  return null;
}

export async function serveStatic(root: string, o: { port?: number; config?: unknown } = {}): Promise<StaticSite> {
  let config: unknown | null = o.config ?? null;
  const server: Server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (path === '/tallyx-config.json') {
        if (config === null) { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }).end(JSON.stringify(config));
        return;
      }
      const file = await fileAt(root, path);
      if (!file) {
        const notFound = join(root, '404.html');
        res.writeHead(404, { 'Content-Type': TYPES['.html'] }).end(await readFile(notFound).catch(() => 'not found'));
        return;
      }
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(await readFile(file));
    })().catch(() => { res.writeHead(500).end(); });
  });
  await new Promise<void>((resolve) => server.listen(o.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    setConfig(next) { config = next; },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
