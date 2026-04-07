import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { runAgentForMessage } from './agent-runner.js';
import { getSetting } from '../utils/config.js';

type ApiHandlerOptions = {
  basicUser: string;
  basicPass: string;
};

type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

function json(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  console.log(`[API] ${status} ${JSON.stringify(body).slice(0, 200)}`);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function verifyBasicAuth(req: IncomingMessage, user: string, pass: string): boolean {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf-8');
  const [u, ...rest] = decoded.split(':');
  return u === user && rest.join(':') === pass;
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) throw new Error('Payload too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

export function createApiHandler(opts: ApiHandlerOptions): RequestHandler {
  return (req, res) => {
    const { method, url } = req;
    console.log(`[API] ${method} ${url}`);

    if (url === '/health') {
      json(res, 200, { status: 'ok', gateway: 'running' });
      return;
    }

    if (url === '/api/query' && method !== 'POST') {
      json(res, 405, { error: 'Method not allowed' });
      return;
    }

    if (url !== '/api/query') {
      res.writeHead(404);
      res.end();
      return;
    }

    if (!verifyBasicAuth(req, opts.basicUser, opts.basicPass)) {
      json(res, 401, { error: 'Unauthorized' });
      return;
    }

    void handleQuery(req, res);
  };
}

async function handleQuery(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: string;
  try {
    body = await readBody(req, 1024 * 1024);
  } catch {
    json(res, 413, { error: 'Payload too large' });
    return;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body);
  } catch {
    json(res, 400, { error: 'Invalid JSON' });
    return;
  }

  const query = parsed.query;
  if (typeof query !== 'string' || query.trim() === '') {
    json(res, 400, { error: 'query is required' });
    return;
  }

  const sessionId = (typeof parsed.sessionId === 'string' && parsed.sessionId) || randomUUID();
  const model = process.env.DEXTER_MODEL || getSetting('modelId', 'gpt-5.4') as string;
  const modelProvider = process.env.DEXTER_PROVIDER || getSetting('provider', 'openai') as string;
  const timeoutMs = parseInt(process.env.DEXTER_AGENT_TIMEOUT_MS || '120000', 10);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const answer = await runAgentForMessage({
      sessionKey: `api:${sessionId}`,
      query: query.trim(),
      model,
      modelProvider,
      maxIterations: 10,
      channel: 'api',
      signal: controller.signal,
    });
    const durationMs = Date.now() - startedAt;
    json(res, 200, { answer, sessionId, durationMs });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const durationMs = Date.now() - startedAt;
    if (msg.includes('abort')) {
      json(res, 504, { error: 'Agent timed out', durationMs });
    } else {
      json(res, 500, { error: msg.slice(0, 200), durationMs });
    }
  } finally {
    clearTimeout(timer);
  }
}
