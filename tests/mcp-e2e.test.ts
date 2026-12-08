import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, describe, expect, it } from 'vitest';
import { createCoretaxMcpServer, startHttpServer } from '../src/index.js';

describe('MCP End-to-End (InMemory & Streamable HTTP)', () => {
  let closeHttp: (() => Promise<void>) | null = null;

  afterAll(async () => {
    if (closeHttp) {
      await closeHttp();
    }
  });

  it('exposes all 12 tools & 3 resources over InMemoryTransport and executes them cleanly', async () => {
    const server = createCoretaxMcpServer();
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(12);
    const names = new Set(tools.map((t) => t.name));
    expect(names.has('faktur_calculate_ppn')).toBe(true);
    expect(names.has('faktur_generate_xml')).toBe(true);
    expect(names.has('bupot_unifikasi_generate_xml')).toBe(true);
    expect(names.has('pph21_calculate')).toBe(true);
    expect(names.has('spt_ppn_reconcile')).toBe(true);

    const { resources } = await client.listResources();
    expect(resources).toHaveLength(3);

    const ppnRes = await client.callTool({
      name: 'faktur_calculate_ppn',
      arguments: { price: 12_000_000, quantity: 1, regime: 'pmk131_non_luxury' },
    });
    const ppnJson = JSON.parse((ppnRes.content as Array<{ text: string }>)[0]!.text);
    expect(ppnJson.otherTaxBase).toBe('11000000');
    expect(ppnJson.vat).toBe('1320000');

    const refRes = await client.callTool({
      name: 'coretax_lookup_reference',
      arguments: { category: 'tax_object_codes', query: '24-104-01' },
    });
    const refJson = JSON.parse((refRes.content as Array<{ text: string }>)[0]!.text);
    expect(refJson.items[0]?.code).toBe('24-104-01');

    const errRes = await client.callTool({
      name: 'faktur_generate_xml',
      arguments: {
        sellerTin: 'bad',
        invoices: [],
      },
    });
    expect(errRes.isError).toBe(true);

    const dlRes = await client.readResource({ uri: 'coretax://reference/deadlines' });
    const firstContent = dlRes.contents[0];
    expect(firstContent && 'text' in firstContent ? firstContent.text : '').toContain('PER-11/PJ/2025');

    await client.close();
    await server.close();
  });

  it('serves /healthz and MCP JSON-RPC over stateless Streamable HTTP', async () => {
    const httpServer = await startHttpServer({ host: '127.0.0.1', port: 0 });
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP port address.');
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    closeHttp = () =>
      new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });

    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as { status: string; name: string };
    expect(healthBody.status).toBe('ok');
    expect(healthBody.name).toBe('coretax-mcp');

    const client = new Client({ name: 'http-test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(12);

    const pphRes = await client.callTool({
      name: 'pph21_calculate',
      arguments: { mode: 'ter_monthly', grossMonthly: 10_000_000, ptkpStatus: 'TK/0' },
    });
    const pphJson = JSON.parse((pphRes.content as Array<{ text: string }>)[0]!.text);
    expect(pphJson.pph21).toBe(200_000);

    await client.close();
  });
});
