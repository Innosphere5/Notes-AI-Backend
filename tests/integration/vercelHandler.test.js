import http from 'node:http';
import { describe, expect, it } from 'vitest';

describe('Vercel serverless handler entrypoint', () => {
  it('handles GET / and GET /healthz via api/index.js without calling listen()', async () => {
    process.env.VERCEL = '1';
    const { default: handler } = await import('../../api/index.js');

    const server = http.createServer((req, res) => {
      void handler(req, res);
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const rootRes = await fetch(`${baseUrl}/`);
      expect(rootRes.status).toBe(200);
      const rootJson = await rootRes.json();
      expect(rootJson.status).toBe('ok');
      expect(rootJson.service).toBe('notes-ai-backend');

      const healthRes = await fetch(`${baseUrl}/healthz`);
      expect(healthRes.status).toBe(200);
      const healthJson = await healthRes.json();
      expect(healthJson.status).toBe('ok');

      const favRes = await fetch(`${baseUrl}/favicon.ico`);
      expect(favRes.status).toBe(204);
    } finally {
      delete process.env.VERCEL;
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
