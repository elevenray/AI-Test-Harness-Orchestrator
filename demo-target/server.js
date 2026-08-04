/**
 * Zero-dependency static server for the demo target.
 *
 * The app under test is a throwaway on purpose. This repo demonstrates a test
 * harness; pointing it at anything real would mean the interesting artifacts
 * (DOM snapshots, generated specs, failure screenshots) could not be committed
 * or shared.
 *
 *   node demo-target/server.js        # http://localhost:4173
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, 'public');
const port = Number(process.env.PORT ?? 4173);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

createServer(async (req, res) => {
  const requested = (req.url ?? '/').split('?')[0];
  const rel = normalize(requested === '/' ? '/index.html' : requested).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, rel);

  if (!file.startsWith(root)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  try {
    const body = await readFile(file);
    const ext = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, () => {
  console.log(`demo target listening on http://localhost:${port}`);
});
