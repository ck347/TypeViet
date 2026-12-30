import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LanguageModel, UserDictionary } from './src/lm.js';
import { ViterbiDecoder } from './src/decoder.js';
import { IMEEngine } from './src/imeEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT ?? 3456);
const HOST = process.env.HOST ?? '127.0.0.1';

const lm = new LanguageModel();
const userDict = new UserDictionary(500);
const decoder = new ViterbiDecoder(lm, userDict);
const sessions = new Map();

function getSession(sessionId = 'default') {
  const id = String(sessionId || 'default');
  if (!sessions.has(id)) {
    sessions.set(id, new IMEEngine(decoder, userDict, { decodeOnSpace: true }));
    if (sessions.size > 100) {
      const oldest = sessions.keys().next().value;
      sessions.delete(oldest);
    }
  }
  return sessions.get(id);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/stats') {
      return sendJson(res, 200, {
        lm: lm.stats(),
        userDict: userDict.stats(),
      });
    }

    if (req.method === 'POST' && pathname === '/api/decode') {
      const body = await readJsonBody(req);
      const result = decoder.decode(String(body.text ?? ''), {
        pins: body.pins ?? {},
        decodeTrailing: body.decodeTrailing ?? true,
        rawMode: Boolean(body.rawMode),
        accentStyle: body.accentStyle === 'traditional' ? 'traditional' : 'modern',
        telexForce: body.telexForce ?? true,
      });
      return sendJson(res, 200, {
        ...result,
        userDict: userDict.stats(),
      });
    }

    if (req.method === 'POST' && pathname === '/api/ime/key') {
      const body = await readJsonBody(req);
      const ime = getSession(body.sessionId);
      return sendJson(
        res,
        200,
        ime.handleKey(String(body.key ?? ''), {
          appendNewlineOnEnter: Boolean(body.appendNewlineOnEnter),
        })
      );
    }

    if (req.method === 'POST' && pathname === '/api/ime/set-buffer') {
      const body = await readJsonBody(req);
      const ime = getSession(body.sessionId);
      return sendJson(res, 200, ime.setRawBuffer(String(body.rawBuffer ?? '')));
    }

    if (req.method === 'POST' && pathname === '/api/ime/select') {
      const body = await readJsonBody(req);
      const ime = getSession(body.sessionId);
      return sendJson(res, 200, ime.selectCandidate(Number(body.wordIndex), body.candidate));
    }

    if (req.method === 'POST' && pathname === '/api/ime/commit') {
      const body = await readJsonBody(req);
      const ime = getSession(body.sessionId);
      return sendJson(res, 200, ime.commit());
    }

    if (req.method === 'POST' && pathname === '/api/ime/mode') {
      const body = await readJsonBody(req);
      const ime = getSession(body.sessionId);
      return sendJson(
        res,
        200,
        ime.setMode({
          decodeOnSpace: body.decodeOnSpace,
          rawMode: body.rawMode,
          accentStyle: body.accentStyle,
          telexForce: body.telexForce,
        })
      );
    }

    if (req.method === 'POST' && pathname === '/api/ime/focus') {
      const body = await readJsonBody(req);
      const ime = getSession(body.sessionId);
      return sendJson(res, 200, ime.focusWord(Number(body.wordIndex)));
    }

    if (req.method === 'POST' && pathname === '/api/ime/reset') {
      const body = await readJsonBody(req);
      const ime = getSession(body.sessionId);
      return sendJson(res, 200, ime.reset());
    }

    if (req.method === 'POST' && pathname === '/api/user-dict/reset') {
      userDict.clear();
      return sendJson(res, 200, { ok: true, userDict: userDict.stats() });
    }

    // Serve static files from public/
    if (req.method === 'GET') {
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, relPath);
      if (!resolved.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      try {
        const content = await fs.readFile(resolved);
        const ext = path.extname(resolved);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        return res.end(content);
      } catch {
        res.writeHead(404);
        return res.end('Not found');
      }
    }

    res.writeHead(405);
    res.end('Method not allowed');
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`vn-pinyin-ime daemon listening at http://${HOST}:${PORT}`);
  console.log('Language model ready:', lm.stats());
});
