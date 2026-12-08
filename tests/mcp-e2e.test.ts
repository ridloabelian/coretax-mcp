import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createCoretaxMcpServer,
  parseAndAuditCoretaxXml,
  startHttpServer,
} from '../src/index.js';

function toolJson(res: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  const txt = (res.content as Array<{ text: string }>)[0]!.text;
  return JSON.parse(txt) as Record<string, unknown>;
}

describe('MCP End-to-End (16 Tools, 3 Resources, Auth & Examples)', () => {
  const closeHooks: Array<() => Promise<void>> = [];

  afterAll(async () => {
    for (const close of closeHooks) {
      await close();
    }
  });

  it('exposes and exercises all 16 tools and 3 resources over InMemoryTransport', async () => {
    const server = createCoretaxMcpServer();
    const client = new Client({ name: 'e2e-client', version: '0.2.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(16);
    const expectedTools = [
      'faktur_calculate_ppn',
      'faktur_validate',
      'faktur_generate_xml',
      'retur_generate_xml',
      'bupot_unifikasi_generate_xml',
      'bupot_bpnr_generate_xml',
      'pph21_calculate',
      'pph21_bpmp_generate_xml',
      'pph21_bp21_generate_xml',
      'pph21_bpa1_generate_xml',
      'coretax_xlsx_to_xml',
      'coretax_xml_to_xlsx',
      'coretax_parse_and_audit_xml',
      'spt_ppn_reconcile',
      'coretax_validate_identifier',
      'coretax_lookup_reference',
    ];
    const toolNames = new Set(tools.map((t) => t.name));
    for (const name of expectedTools) {
      expect(toolNames.has(name)).toBe(true);
    }

    const { resources } = await client.listResources();
    expect(resources).toHaveLength(3);
    for (const uri of [
      'coretax://reference/deadlines',
      'coretax://reference/faktur-rules',
      'coretax://reference/ter-tables',
    ]) {
      const r = await client.readResource({ uri });
      const first = r.contents[0];
      const text = first && 'text' in first ? first.text : '';
      expect(text.length).toBeGreaterThan(20);
      if (uri === 'coretax://reference/deadlines') {
        expect(text).toContain('PER-11/PJ/2025');
      }
      if (uri === 'coretax://reference/faktur-rules') {
        expect(text).toContain('PMK 131/2024');
      }
      if (uri === 'coretax://reference/ter-tables') {
        expect(text).toContain('terMonthlyA');
      }
    }

    // 1. faktur_calculate_ppn
    const ppn = toolJson(
      await client.callTool({
        name: 'faktur_calculate_ppn',
        arguments: { price: 12_000_000, quantity: 1, regime: 'pmk131_non_luxury' },
      }),
    );
    expect(ppn['otherTaxBase']).toBe('11000000');
    expect(ppn['vat']).toBe('1320000');

    // 2. faktur_validate & 3. faktur_generate_xml
    const fakturArgs = {
      sellerTin: '0123456789012345',
      invoices: [
        {
          date: '2026-04-08',
          transactionCode: '04',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0987654321098765',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT Pembeli',
          buyerAddress: 'Jakarta',
          buyerIdTku: '0987654321098765000000',
          items: [
            {
              kind: 'B',
              name: 'Jasa Audit',
              unit: 'UM.0030',
              price: 12_000_000,
              quantity: 1,
              taxBase: 12_000_000,
              otherTaxBase: 11_000_000,
              vatRate: 12,
              vat: 1_320_000,
            },
          ],
        },
      ],
    };
    const fVal = toolJson(await client.callTool({ name: 'faktur_validate', arguments: fakturArgs }));
    expect(fVal['valid']).toBe(true);

    const fGen = toolJson(await client.callTool({ name: 'faktur_generate_xml', arguments: fakturArgs }));
    expect(fGen['valid']).toBe(true);
    const fakturXml = String(fGen['xml']);
    expect(fakturXml).toContain('<TaxInvoiceBulk');

    const errGen = await client.callTool({
      name: 'faktur_generate_xml',
      arguments: { sellerTin: 'bad', invoices: [] },
    });
    expect(errGen.isError).toBe(true);

    // 4. retur_generate_xml
    const retGen = toolJson(
      await client.callTool({
        name: 'retur_generate_xml',
        arguments: {
          buyerTin: '0123456789012345',
          returns: [
            {
              invoiceNumber: '04002600000000001',
              sellerTin: '0987654321098765',
              returnDate: '2026-04-20',
              rows: [
                {
                  name: 'Barang A',
                  quantity: 2,
                  unit: 'UM.0018',
                  unitPrice: 1_200_000,
                  returnQuantity: 1,
                  useOtherTaxBase: true,
                },
              ],
            },
          ],
        },
      }),
    );
    expect(retGen['valid']).toBe(true);
    expect(String(retGen['xml'])).toContain('<InputTaxInvoiceReturn>');

    // 5. bupot_unifikasi_generate_xml
    const bpuGen = toolJson(
      await client.callTool({
        name: 'bupot_unifikasi_generate_xml',
        arguments: {
          tin: '0123456789012345',
          slips: [
            {
              taxPeriodMonth: 4,
              taxPeriodYear: 2026,
              counterpartTin: '0987654321098765',
              recipientIdTku: '0987654321098765000000',
              taxObjectCode: '24-104-24',
              taxBase: 10_000_000,
              rate: 2,
              document: 'CommercialInvoice',
              documentNumber: 'INV/001',
              documentDate: '2026-04-10',
              withholderIdTku: '0123456789012345000000',
              withholdingDate: '2026-04-15',
            },
          ],
        },
      }),
    );
    expect(bpuGen['totalWithheldPph']).toBe('200000');

    // 6. bupot_bpnr_generate_xml
    const bpnrGen = toolJson(
      await client.callTool({
        name: 'bupot_bpnr_generate_xml',
        arguments: {
          tin: '0123456789012345',
          slips: [
            {
              taxPeriodMonth: 4,
              taxPeriodYear: 2026,
              counterpartTin: 'SG-999',
              counterpartReceiptNumber: 'SKD-SG-01',
              counterpartName: 'CloudCo Pte Ltd',
              counterpartCountry: 'SGP',
              counterpartAddress: 'Singapore',
              taxCertificate: 'COD',
              taxObjectCode: '27-104-01',
              grossIncome: 50_000_000,
              rate: 10,
              document: 'CommercialInvoice',
              documentNumber: 'INV-SG-1',
              documentDate: '2026-04-10',
              withholdingDate: '2026-04-15',
              withholderIdTku: '0123456789012345000000',
            },
          ],
        },
      }),
    );
    expect(bpnrGen['totalWithheldPph26']).toBe('5000000');
    expect(String(bpnrGen['xml'])).toContain('<BpnrBulk');

    // 7. pph21_calculate
    const pphCalc = toolJson(
      await client.callTool({
        name: 'pph21_calculate',
        arguments: { mode: 'ter_monthly', grossMonthly: 10_000_000, ptkpStatus: 'TK/0' },
      }),
    );
    expect(pphCalc['pph21']).toBe(200_000);

    // 8. pph21_bpmp_generate_xml
    const bpmpGen = toolJson(
      await client.callTool({
        name: 'pph21_bpmp_generate_xml',
        arguments: {
          tin: '0123456789012345',
          slips: [
            {
              taxPeriodMonth: 4,
              taxPeriodYear: 2026,
              counterpartTin: '3273010101900001',
              ptkpStatus: 'TK/0',
              position: 'Engineer',
              gross: 10_000_000,
              idTku: '0123456789012345000000',
              withholdingDate: '2026-04-28',
            },
          ],
        },
      }),
    );
    expect(bpmpGen['totalPph21']).toBe('200000');

    // 9. pph21_bp21_generate_xml
    const bp21Gen = toolJson(
      await client.callTool({
        name: 'pph21_bp21_generate_xml',
        arguments: {
          tin: '0123456789012345',
          slips: [
            {
              taxPeriodMonth: 4,
              taxPeriodYear: 2026,
              counterpartTin: '3273010101900002',
              recipientIdTku: '3273010101900002000000',
              ptkpStatus: 'TK/0',
              taxObjectCode: '21-100-07',
              gross: 20_000_000,
              deemed: 50,
              rate: 5,
              document: 'PaymentProof',
              documentNumber: 'PAY-1',
              documentDate: '2026-04-15',
              withholderIdTku: '0123456789012345000000',
              withholdingDate: '2026-04-20',
            },
          ],
        },
      }),
    );
    expect(bp21Gen['totalPph21']).toBe('500000');

    // 10. pph21_bpa1_generate_xml
    const bpa1Gen = toolJson(
      await client.callTool({
        name: 'pph21_bpa1_generate_xml',
        arguments: {
          tin: '0123456789012345',
          slips: [
            {
              taxPeriodMonthStart: 1,
              taxPeriodMonthEnd: 12,
              taxPeriodYear: 2026,
              counterpartTin: '3273010101900001',
              ptkpStatus: 'TK/0',
              position: 'Engineer',
              salaryPensionJhtTht: 120_000_000,
              article21IncomeTax: 2_200_000,
              idTku: '0123456789012345000000',
              withholdingDate: '2026-12-31',
            },
          ],
        },
      }),
    );
    expect(bpa1Gen['totalAnnualPph21']).toBe('3000000');
    expect(bpa1Gen['totalDecemberSettlement']).toBe('800000');
    expect(String(bpa1Gen['xml'])).toContain('<A1Bulk');

    // 11. coretax_xml_to_xlsx & 12. coretax_xlsx_to_xml
    const toXlsx = toolJson(
      await client.callTool({
        name: 'coretax_xml_to_xlsx',
        arguments: { xml: fakturXml },
      }),
    );
    expect(toXlsx['documentType']).toBe('TaxInvoiceBulk');
    const xlsxBase64 = String(toXlsx['base64']);
    expect(xlsxBase64.length).toBeGreaterThan(100);

    const toXml = toolJson(
      await client.callTool({
        name: 'coretax_xlsx_to_xml',
        arguments: { base64: xlsxBase64 },
      }),
    );
    expect(toXml['documentType']).toBe('TaxInvoiceBulk');
    expect(String(toXml['xml']).trim()).toBe(fakturXml.trim());

    // 13. coretax_parse_and_audit_xml
    const audited = toolJson(
      await client.callTool({
        name: 'coretax_parse_and_audit_xml',
        arguments: { xml: String(bpnrGen['xml']) },
      }),
    );
    expect(audited['documentType']).toBe('BpnrBulk');
    expect(audited['valid']).toBe(true);

    // 14. spt_ppn_reconcile
    const rec = toolJson(
      await client.callTool({
        name: 'spt_ppn_reconcile',
        arguments: {
          outputInvoicesXml: [fakturXml],
          manualInputEntries: [{ trxCode: '05', taxBase: 10_000_000, vat: 110_000 }],
        },
      }),
    );
    expect(rec['vatInputNonCreditable']).toBe('110000');
    expect(rec['vatBalance']).toBe('1320000');

    // 15. coretax_validate_identifier
    const idCheck = toolJson(
      await client.callTool({
        name: 'coretax_validate_identifier',
        arguments: { type: 'faktur17', value: '04002600000000001' },
      }),
    );
    expect(idCheck['valid']).toBe(true);

    // 16. coretax_lookup_reference
    const refRes = toolJson(
      await client.callTool({
        name: 'coretax_lookup_reference',
        arguments: { category: 'tax_object_codes', query: '24-104-24' },
      }),
    );
    expect((refRes['items'] as Array<{ code: string }>)[0]?.code).toBe('24-104-24');

    await client.close();
    await server.close();
  });

  it('audits all XML files in examples/ cleanly', () => {
    const exDir = path.resolve(import.meta.dirname, '../examples');
    const xmlFiles = fs.readdirSync(exDir).filter((f) => f.endsWith('.xml'));
    expect(xmlFiles.length).toBeGreaterThanOrEqual(3);
    for (const file of xmlFiles) {
      const content = fs.readFileSync(path.join(exDir, file), 'utf8');
      const res = parseAndAuditCoretaxXml(content);
      expect(res.valid, `${file} should pass audit`).toBe(true);
      expect(res.errors).toEqual([]);
    }
  });

  it('enforces CORETAX_MCP_TOKEN Bearer auth (401/200), 405 methods, and disables remote FS paths on Streamable HTTP', async () => {
    const token = 'secret-pkp-token-2026';
    const httpServer = await startHttpServer({ host: '127.0.0.1', port: 0, authToken: token });
    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP port address.');
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    closeHooks.push(
      () =>
        new Promise<void>((resolve, reject) => {
          httpServer.close((err) => (err ? reject(err) : resolve()));
        }),
    );

    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as Record<string, unknown>;
    expect(healthJson['status']).toBe('ok');
    expect(healthJson['name']).toBe('coretax-mcp');
    expect(healthJson['version']).toBe('0.2.0');

    // 405 on GET / DELETE
    expect((await fetch(`${baseUrl}/mcp`, { method: 'GET' })).status).toBe(405);
    expect((await fetch(`${baseUrl}/mcp`, { method: 'DELETE' })).status).toBe(405);

    // 401 when token missing or invalid
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(unauth.status).toBe(401);

    const wrongAuth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer wrong-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(wrongAuth.status).toBe(401);

    // Valid Bearer auth via MCP StreamableHTTPClientTransport
    const client = new Client({ name: 'http-auth-client', version: '0.2.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${token}` },
      },
    });
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(16);

    // Remote HTTP mode must refuse server filesystem filePath
    const fsErr = await client.callTool({
      name: 'coretax_xlsx_to_xml',
      arguments: { filePath: '/etc/passwd' },
    });
    expect(fsErr.isError).toBe(true);
    expect(String((fsErr.content as Array<{ text: string }>)[0]?.text)).toContain(
      'Filesystem filePath is disabled',
    );

    await client.close();
  });
});
