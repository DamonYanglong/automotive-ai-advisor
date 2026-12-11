import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluate, scenarios } from './advisor.ts';
import { SessionStore } from './session-store.ts';

const COOKIE = 'advisor_session';
const MAX_BODY_BYTES = 4096;
const MAX_MESSAGE_LENGTH = 1000;
const SESSION_TOKEN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const PUBLIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
]);

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function assertSameOrigin(request: IncomingMessage): void {
  const origin = request.headers.origin;
  if (origin === undefined) return;
  let target: URL;
  try {
    target = new URL(origin);
  } catch {
    throw new HttpError(403, 'Request origin is not allowed.');
  }
  if (!['http:', 'https:'].includes(target.protocol) || target.host !== request.headers.host) {
    throw new HttpError(403, 'Request origin is not allowed.');
  }
}

function getSessionToken(request: IncomingMessage): string | null {
  const cookies = request.headers.cookie?.split(';') ?? [];
  const hit = cookies.map(cookie => cookie.trim()).find(cookie => cookie.startsWith(`${COOKIE}=`));
  const token = hit?.slice(COOKIE.length + 1);
  return token && SESSION_TOKEN.test(token) ? token : null;
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Send an application/json request.');
  }
  if (Number(request.headers['content-length']) > MAX_BODY_BYTES) {
    request.resume();
    throw new HttpError(413, 'Request body is too large.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      request.resume();
      throw new HttpError(413, 'Request body is too large.');
    }
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Send a valid JSON object.');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'Send a valid JSON object.');
  }
  return value as Record<string, unknown>;
}

function createHandler(store: SessionStore) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const pathname = request.url?.split('?', 1)[0] ?? '/';
    const method = request.method;

    if (method === 'GET' || method === 'HEAD') {
      const entry = PUBLIC_FILES.get(pathname);
      if (entry) {
        const content = await readFile(new URL(`../public/${entry.file}`, import.meta.url));
        response.writeHead(200, { 'Content-Type': entry.type, 'Content-Length': content.length });
        response.end(method === 'HEAD' ? undefined : content);
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/scenarios') {
      sendJson(response, 200, { scenarios });
      return;
    }

    if (method === 'POST') assertSameOrigin(request);
    if (method === 'POST' && pathname === '/api/sessions') {
      const { scenarioId } = await readJson(request);
      if (!scenarios.some(scenario => scenario.id === scenarioId)) throw new HttpError(400, 'Choose a known scenario.');
      const { session, token } = store.create(scenarioId as string);
      const secure = 'encrypted' in request.socket && request.socket.encrypted ? '; Secure' : '';
      response.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/${secure}`);
      sendJson(response, 201, session);
      return;
    }

    const readSession = method === 'GET' && pathname === '/api/session';
    const writeSession = method === 'POST' && [
      '/api/session/messages', '/api/session/handoff', '/api/session/opt-out',
    ].includes(pathname);
    if (!readSession && !writeSession) throw new HttpError(404, 'Route not found.');
    const token = getSessionToken(request);
    const session = token && store.getByToken(token);
    if (!session) throw new HttpError(404, 'Start a scenario first.');

    if (readSession) {
      sendJson(response, 200, session);
      return;
    }

    if (pathname === '/api/session/messages') {
      const { message } = await readJson(request);
      if (typeof message !== 'string' || !message.trim() || message.length > MAX_MESSAGE_LENGTH) {
        throw new HttpError(400, `Enter a message between 1 and ${MAX_MESSAGE_LENGTH} characters.`);
      }
      const text = message.trim();
      const answer = await evaluate(text, session.scenarioId);
      sendJson(response, 200, store.appendTurn(session.id, text, answer));
      return;
    }

    if (pathname === '/api/session/handoff') {
      const { decision } = await readJson(request);
      if (decision !== 'accept' && decision !== 'decline') throw new HttpError(400, 'Choose accept or decline.');
      const result = store.decideHandoff(session.id, decision);
      if (result === 'not_offered') throw new HttpError(409, 'There is no active handoff to decide.');
      sendJson(response, 200, result);
      return;
    }

    request.resume();
    sendJson(response, 200, store.optOut(session.id));
  };
}

export function createAdvisorServer(store: SessionStore) {
  const handle = createHandler(store);
  return createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (response.destroyed || response.headersSent) return;
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error('Advisor request failed:', error);
      sendJson(response, 500, { error: 'The advisor could not complete this request.' });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const filename = process.env.DB_PATH ?? fileURLToPath(new URL('../.runtime/advisor.sqlite', import.meta.url));
  if (filename !== ':memory:') mkdirSync(dirname(filename), { mode: 0o700, recursive: true });
  const host = process.env.HOST ?? '127.0.0.1';
  const port = Number(process.env.PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535.');
  const store = new SessionStore(filename);
  const server = createAdvisorServer(store);
  server.once('close', () => store.close());
  server.listen(port, host, () => console.log(`Advisor listening on http://${host}:${port}`));
}
