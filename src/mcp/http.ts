import crypto from 'node:crypto';
import type http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createCoretaxMcpServer, SERVER_NAME, SERVER_VERSION } from './server.js';

interface ExpressRequest extends IncomingMessage {
  body?: unknown;
}

interface ExpressResponse extends ServerResponse {
  status(code: number): ExpressResponse;
  json(body: unknown): void;
}

export interface HttpServerOptions {
  host?: string;
  port?: number;
  authToken?: string;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createHttpApp(options: HttpServerOptions = {}) {
  const host = options.host ?? '127.0.0.1';
  const expectedToken = options.authToken ?? process.env['CORETAX_MCP_TOKEN'];
  const app = createMcpExpressApp({ host });

  app.get('/healthz', (_req: ExpressRequest, res: ExpressResponse) => {
    res.json({
      status: 'ok',
      name: SERVER_NAME,
      version: SERVER_VERSION,
      mode: 'stateless-streamable-http',
    });
  });

  app.post('/mcp', async (req: ExpressRequest, res: ExpressResponse) => {
    if (expectedToken) {
      const auth = req.headers.authorization ?? '';
      const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!provided || !constantTimeEquals(provided, expectedToken)) {
        res.status(401).json({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Unauthorized: invalid or missing Bearer token.' },
          id: null,
        });
        return;
      }
    }

    const server = createCoretaxMcpServer({
      allowFilesystemPaths: process.env['CORETAX_HTTP_ALLOW_FS'] === '1',
    });
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
    } catch (error) {
      console.error('[coretax-mcp] Error handling HTTP MCP request:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  });

  app.get('/mcp', (_req: ExpressRequest, res: ExpressResponse) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
  });

  app.delete('/mcp', (_req: ExpressRequest, res: ExpressResponse) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
  });

  return app;
}

export async function startHttpServer(options: HttpServerOptions = {}): Promise<http.Server> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 3100;
  const app = createHttpApp({ ...options, host, port });

  return new Promise((resolve, reject) => {
    const srv = app.listen(port, host, () => {
      const addr = srv.address();
      const boundPort = addr && typeof addr !== 'string' ? addr.port : port;
      console.error(`[coretax-mcp] Streamable HTTP server listening on http://${host}:${boundPort}/mcp`);
      resolve(srv);
    });
    srv.on('error', reject);
  });
}
