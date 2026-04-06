import { describe, expect, test, beforeAll, afterAll, mock } from 'bun:test';

// Mock runAgentForMessage before importing api module
mock.module('./agent-runner.js', () => ({
  runAgentForMessage: async () => 'mocked agent answer',
}));

// Must import after mock setup
const { createApiHandler } = await import('./api.js');

const TEST_USER = 'testuser';
const TEST_PASS = 'testpass';

function basicAuth(user: string, pass: string): string {
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

/**
 * Helper to call the API handler with a fake request.
 */
async function callHandler(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  const handler = createApiHandler({ basicUser: TEST_USER, basicPass: TEST_PASS });

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let statusCode = 200;
    const resHeaders: Record<string, string> = {};

    const req = {
      method,
      url,
      headers,
      [Symbol.asyncIterator]: async function* () {
        if (body) yield Buffer.from(body);
      },
    };

    const res = {
      writeHead(code: number, hdrs?: Record<string, string>) {
        statusCode = code;
        if (hdrs) Object.assign(resHeaders, hdrs);
      },
      end(data?: string) {
        resolve({
          status: statusCode,
          headers: resHeaders,
          body: data ?? '',
        });
      },
    };

    handler(req as any, res as any);
  });
}

describe('Web API', () => {
  describe('GET /health', () => {
    test('returns 200 with status ok', async () => {
      const res = await callHandler('GET', '/health');
      expect(res.status).toBe(200);
      const json = JSON.parse(res.body);
      expect(json.status).toBe('ok');
    });

    test('does not require authentication', async () => {
      const res = await callHandler('GET', '/health');
      expect(res.status).toBe(200);
    });
  });

  describe('POST /api/query', () => {
    test('returns 401 without Authorization header', async () => {
      const res = await callHandler('POST', '/api/query', {
        'content-type': 'application/json',
      }, JSON.stringify({ query: 'test' }));
      expect(res.status).toBe(401);
    });

    test('returns 401 with wrong credentials', async () => {
      const res = await callHandler('POST', '/api/query', {
        'content-type': 'application/json',
        authorization: basicAuth('wrong', 'creds'),
      }, JSON.stringify({ query: 'test' }));
      expect(res.status).toBe(401);
    });

    test('returns 400 when query is missing', async () => {
      const res = await callHandler('POST', '/api/query', {
        'content-type': 'application/json',
        authorization: basicAuth(TEST_USER, TEST_PASS),
      }, JSON.stringify({}));
      expect(res.status).toBe(400);
    });

    test('returns 400 when query is empty string', async () => {
      const res = await callHandler('POST', '/api/query', {
        'content-type': 'application/json',
        authorization: basicAuth(TEST_USER, TEST_PASS),
      }, JSON.stringify({ query: '' }));
      expect(res.status).toBe(400);
    });

    test('returns 400 when body is not valid JSON', async () => {
      const res = await callHandler('POST', '/api/query', {
        'content-type': 'application/json',
        authorization: basicAuth(TEST_USER, TEST_PASS),
      }, 'not json');
      expect(res.status).toBe(400);
    });

    test('returns 200 with answer on valid request', async () => {
      const res = await callHandler('POST', '/api/query', {
        'content-type': 'application/json',
        authorization: basicAuth(TEST_USER, TEST_PASS),
      }, JSON.stringify({ query: 'ソニーの財務分析をして' }));
      expect(res.status).toBe(200);
      const json = JSON.parse(res.body);
      expect(json.answer).toBe('mocked agent answer');
      expect(json.sessionId).toBeTypeOf('string');
      expect(json.durationMs).toBeTypeOf('number');
    });

    test('reuses sessionId when provided', async () => {
      const res = await callHandler('POST', '/api/query', {
        'content-type': 'application/json',
        authorization: basicAuth(TEST_USER, TEST_PASS),
      }, JSON.stringify({ query: 'test', sessionId: 'my-session-123' }));
      expect(res.status).toBe(200);
      const json = JSON.parse(res.body);
      expect(json.sessionId).toBe('my-session-123');
    });
  });

  describe('unknown routes', () => {
    test('returns 404 for unknown path', async () => {
      const res = await callHandler('GET', '/unknown');
      expect(res.status).toBe(404);
    });

    test('returns 405 for GET /api/query', async () => {
      const res = await callHandler('GET', '/api/query', {
        authorization: basicAuth(TEST_USER, TEST_PASS),
      });
      expect(res.status).toBe(405);
    });
  });
});
