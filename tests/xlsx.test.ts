import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildBpuBulkXml } from '../src/core/bupot-unifikasi.js';
import { buildTaxInvoiceXml } from '../src/core/faktur.js';
import { buildBp21Xml, buildBpmpXml } from '../src/core/pph21.js';
import { buildReturXml } from '../src/core/retur.js';
import {
  colIndexToLetters,
  colLettersToIndex,
  crc32,
  excelSerialToIsoDate,
  readXlsxBuffer,
  readZipBuffer,
  writeXlsxBuffer,
  writeZipBuffer,
} from '../src/core/xlsx.js';
import {
  convertCoretaxXmlToXlsxBuffer,
  convertDjpXlsxToCoretaxXml,
} from '../src/core/xlsx-templates.js';

const FAKTUR_FIXTURE_PATH = path.resolve(import.meta.dirname, 'fixtures/sample-faktur-pk-v1.4.xml');

/**
 * Build a raw ZIP buffer bypassing writeZipBuffer's safety checks so security tests
 * can craft path-traversal, >64-entry, and spoofed-size ZIP-bomb payloads.
 */
function buildRawZipForSecurityTest(
  entries: Array<{ name: string; rawData: Buffer; spoofUncompressedSize?: number }>,
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.rawData);
    const compressed = deflateRawSync(entry.rawData);
    const declaredSize = entry.spoofUncompressedSize ?? entry.rawData.length;

    const lh = Buffer.alloc(30 + nameBytes.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(declaredSize, 22);
    lh.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(lh, 30);
    locals.push(lh, compressed);

    const ch = Buffer.alloc(46 + nameBytes.length);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compressed.length, 20);
    ch.writeUInt32LE(declaredSize, 24);
    ch.writeUInt16LE(nameBytes.length, 28);
    ch.writeUInt32LE(offset, 42);
    nameBytes.copy(ch, 46);
    centrals.push(ch);

    offset += lh.length + compressed.length;
  }

  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, cd, eocd]);
}

describe('Zero-Dep XLSX Engine & Security', () => {
  it('converts column letters/indices and Excel 1900 serial dates accurately', () => {
    expect(colIndexToLetters(0)).toBe('A');
    expect(colIndexToLetters(25)).toBe('Z');
    expect(colIndexToLetters(26)).toBe('AA');
    expect(colLettersToIndex('A')).toBe(0);
    expect(colLettersToIndex('Z')).toBe(25);
    expect(colLettersToIndex('AA')).toBe(26);
    expect(excelSerialToIsoDate(46120)).toBe('2026-04-08');
  });

  it('preserves leading zeros for 16-digit TIN, 22-digit NITKU, 17-digit invoice, and 2-digit TrxCode with @ text style', () => {
    const tin16 = '0001234567890123';
    const nitku22 = '0001234567890123000000';
    const invoice17 = '04002600000000001';
    const trxCode = '04';

    const buf = writeXlsxBuffer([
      {
        name: 'IDs',
        rows: [
          ['TIN', 'NITKU', 'Invoice', 'TrxCode', 'Amount'],
          [tin16, nitku22, invoice17, trxCode, 12000000],
        ],
      },
    ]);

    const zipEntries = readZipBuffer(buf);
    const stylesXml = zipEntries.get('xl/styles.xml')?.toString('utf8') ?? '';
    const sheetXml = zipEntries.get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? '';
    expect(stylesXml).toContain('numFmtId="49"');
    expect(sheetXml).toContain('s="1" t="inlineStr"');

    const parsed = readXlsxBuffer(buf);
    expect(parsed['IDs']).toEqual([
      ['TIN', 'NITKU', 'Invoice', 'TrxCode', 'Amount'],
      [tin16, nitku22, invoice17, trxCode, '12000000'],
    ]);
  });

  it('parses sharedStrings (plain t="s" + rich text <r><t>), sparse cells, and Excel serial date 46120 -> 2026-04-08', () => {
    const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/xl/workbook.xml"/>
</Relationships>`;

    const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="SparseSheet" sheetId="1" r:id="rId10"/>
  </sheets>
</workbook>`;

    const workbookRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId11" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId12" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

    const styles = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>
  </numFmts>
  <cellXfs count="3">
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
    <xf numFmtId="164"/>
  </cellXfs>
</styleSheet>`;

    const sharedStrings = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
  <si><t xml:space="preserve">0009876543210001</t></si>
  <si><r><t>PT Maju</t></r><r><t>Sejahtera</t></r></si>
</sst>`;

    const sheet1 = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="C1" t="s"><v>1</v></c>
      <c r="AA1" s="1"><v>46120</v></c>
    </row>
    <row r="3">
      <c r="B3" s="2"><v>46120</v></c>
      <c r="D3" t="b"><v>1</v></c>
    </row>
  </sheetData>
</worksheet>`;

    const zipBuf = writeZipBuffer([
      { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
      { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
      { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
      { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
      { name: 'xl/styles.xml', data: Buffer.from(styles, 'utf8') },
      { name: 'xl/sharedStrings.xml', data: Buffer.from(sharedStrings, 'utf8') },
      { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheet1, 'utf8') },
    ]);

    const sheets = readXlsxBuffer(zipBuf);
    const rows = sheets['SparseSheet']!;
    expect(rows.length).toBe(3);
    expect(rows[0]![0]).toBe('0009876543210001');
    expect(rows[0]![1]).toBe('');
    expect(rows[0]![2]).toBe('PT MajuSejahtera');
    expect(rows[0]![26]).toBe('2026-04-08');
    expect(rows[1]).toEqual([]);
    expect(rows[2]).toEqual(['', '2026-04-08', '', 'TRUE']);
  });

  it('rejects ZIP-bomb payloads (>25MB actual or declared), >64 ZIP entries, ../ traversal, leading /, and XXE', () => {
    const bombData = Buffer.alloc(26 * 1024 * 1024, 0x41);
    const spoofedBomb = buildRawZipForSecurityTest([
      { name: 'xl/workbook.xml', rawData: bombData, spoofUncompressedSize: 128 },
    ]);
    expect(() => readZipBuffer(spoofedBomb)).toThrow(/25 MB|larger than/i);

    const declaredBomb = buildRawZipForSecurityTest([
      { name: 'xl/workbook.xml', rawData: bombData },
    ]);
    expect(() => readZipBuffer(declaredBomb)).toThrow(/25 MB/i);

    const tooManyEntries = buildRawZipForSecurityTest(
      Array.from({ length: 65 }, (_, i) => ({
        name: `entry_${i}.txt`,
        rawData: Buffer.from('ok'),
      })),
    );
    expect(() => readZipBuffer(tooManyEntries)).toThrow(/64/);

    const dotDotTraversal = buildRawZipForSecurityTest([
      { name: 'xl/../../etc/passwd', rawData: Buffer.from('root:x:0:0') },
    ]);
    expect(() => readZipBuffer(dotDotTraversal)).toThrow(/traversal|ditolak/i);

    const leadingSlash = buildRawZipForSecurityTest([
      { name: '/etc/passwd', rawData: Buffer.from('root:x:0:0') },
    ]);
    expect(() => readZipBuffer(leadingSlash)).toThrow(/absolut|traversal|ditolak/i);

    const xxeXlsx = writeZipBuffer([
      {
        name: 'xl/workbook.xml',
        data: Buffer.from(
          '<?xml version="1.0"?><!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]><workbook><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>',
          'utf8',
        ),
      },
    ]);
    expect(() => readXlsxBuffer(xxeXlsx)).toThrow(/XXE/i);
  });
});

describe('DJP XLSX <-> Coretax XML Round-Trip Templates', () => {
  it('round-trips TaxInvoiceBulk (XML -> XLSX -> XML) including official DJP fixture and leading-zero TIN', async () => {
    const officialXml = fs.readFileSync(FAKTUR_FIXTURE_PATH, 'utf8').trim();
    const xlsxOut = await convertCoretaxXmlToXlsxBuffer(officialXml);
    expect(xlsxOut.documentType).toBe('TaxInvoiceBulk');
    expect(xlsxOut.sheetNames).toEqual(['Faktur', 'DetailFaktur']);
    expect(xlsxOut.rowCount).toBeGreaterThan(0);

    const roundTripped = await convertDjpXlsxToCoretaxXml(xlsxOut.buffer);
    expect(roundTripped.documentType).toBe('TaxInvoiceBulk');
    expect(roundTripped.recordCount).toBe(1);
    expect(roundTripped.xml.trim()).toBe(officialXml);
    expect(roundTripped.warnings.some((w) => w.code === 'COUNTRY_IND_WARNING')).toBe(true);

    // Also test a leading-zero TIN + multi-item TrxCode 04 invoice
    const customXml = buildTaxInvoiceXml({
      sellerTin: '0001234567890123',
      invoices: [
        {
          date: '2026-04-08',
          transactionCode: '04',
          sellerIdTku: '0001234567890123000000',
          buyerTin: '0098765432109876',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT Nusantara Jaya',
          buyerAddress: 'Jl. Asia Afrika No. 88, Bandung',
          buyerEmail: 'tax@nusantara.id',
          buyerIdTku: '0098765432109876000000',
          items: [
            {
              kind: 'B',
              code: '000000',
              name: 'Jasa Implementasi ERP',
              unit: 'UM.0030',
              price: 12_000_000,
              quantity: 1,
              totalDiscount: 0,
              taxBase: 12_000_000,
              otherTaxBase: 11_000_000,
              vatRate: 12,
              vat: 1_320_000,
            },
            {
              kind: 'A',
              code: '000000',
              name: 'Perangkat Server',
              unit: 'UM.0018',
              price: 24_000_000,
              quantity: 1,
              totalDiscount: 0,
              taxBase: 24_000_000,
              otherTaxBase: 22_000_000,
              vatRate: 12,
              vat: 2_640_000,
            },
          ],
        },
      ],
    });

    const xlsx2 = await convertCoretaxXmlToXlsxBuffer(customXml);
    const rt2 = await convertDjpXlsxToCoretaxXml(xlsx2.buffer);
    expect(rt2.xml.trim()).toBe(customXml.trim());
    expect(rt2.xml).toContain('<TIN>0001234567890123</TIN>');
    expect(rt2.xml).toContain('<TrxCode>04</TrxCode>');
  });

  it('verifies generated TaxInvoiceBulk .xlsx with Python zipfile + xml.etree.ElementTree', async () => {
    const xml = buildTaxInvoiceXml({
      sellerTin: '0001234567890123',
      invoices: [
        {
          date: '2026-04-08',
          transactionCode: '04',
          sellerIdTku: '0001234567890123000000',
          buyerTin: '0098765432109876',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT Maju Terus',
          buyerAddress: 'Jakarta',
          buyerIdTku: '0098765432109876000000',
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
    });

    const { buffer } = await convertCoretaxXmlToXlsxBuffer(xml);
    const pyScript = [
      'import io, json, sys, zipfile',
      'import xml.etree.ElementTree as ET',
      'data = sys.stdin.buffer.read()',
      'with zipfile.ZipFile(io.BytesIO(data), "r") as zf:',
      '    assert zf.testzip() is None, "CRC check failed"',
      '    wb = ET.fromstring(zf.read("xl/workbook.xml"))',
      '    ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}',
      '    sheets = [el.attrib["name"] for el in wb.findall(".//s:sheet", ns)]',
      '    styles = ET.fromstring(zf.read("xl/styles.xml"))',
      '    xfs = styles.findall(".//s:cellXfs/s:xf", ns)',
      '    xf1_fmt = xfs[1].attrib.get("numFmtId")',
      '    s1 = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))',
      '    cells = {c.attrib["r"]: "".join(c.itertext()) for c in s1.findall(".//s:c", ns)}',
      '    print(json.dumps({"sheets": sheets, "xf1_fmt": xf1_fmt, "b1": cells["B1"], "b3": cells["B3"], "d3": cells["D3"], "j3": cells["J3"]}))',
    ].join('\n');

    const stdout = execFileSync('python3', ['-c', pyScript], {
      input: buffer,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(stdout) as {
      sheets: string[];
      xf1_fmt: string;
      b1: string;
      b3: string;
      d3: string;
      j3: string;
    };
    expect(parsed.sheets).toEqual(['Faktur', 'DetailFaktur']);
    expect(parsed.xf1_fmt).toBe('49');
    expect(parsed.b1).toBe('0001234567890123');
    expect(parsed.b3).toBe('2026-04-08');
    expect(parsed.d3).toBe('04');
    expect(parsed.j3).toBe('0001234567890123000000');
  });

  it('round-trips InputTaxInvoiceReturn (XML -> XLSX -> XML)', async () => {
    const xml = buildReturXml({
      buyerTin: '0123456789012345',
      returns: [
        {
          invoiceNumber: '04002600000000001',
          sellerTin: '0987654321098765',
          returnDate: '2026-05-14',
          rows: [
            {
              type: 'A',
              name: 'Komponen Elektronik',
              code: '000000',
              quantity: 10,
              unit: 'UM.0018',
              unitPrice: 1_200_000,
              returnQuantity: 5,
              useOtherTaxBase: true,
            },
          ],
        },
      ],
    });

    const xlsx = await convertCoretaxXmlToXlsxBuffer(xml);
    expect(xlsx.documentType).toBe('InputTaxInvoiceReturn');
    expect(xlsx.sheetNames).toEqual(['Retur', 'DetailRetur']);

    const rt = await convertDjpXlsxToCoretaxXml(xlsx.buffer);
    expect(rt.documentType).toBe('InputTaxInvoiceReturn');
    expect(rt.recordCount).toBe(1);
    expect(rt.xml.trim()).toBe(xml.trim());
  });

  it('round-trips BpuBulk (XML -> XLSX -> XML)', async () => {
    const { xml } = buildBpuBulkXml({
      tin: '0029482015507000',
      slips: [
        {
          taxPeriodMonth: 5,
          taxPeriodYear: 2026,
          counterpartTin: '0112233445566778',
          recipientIdTku: '0112233445566778000000',
          taxCertificate: 'N/A',
          taxObjectCode: '24-104-01',
          taxBase: 10_000_000,
          rate: 2,
          document: 'CommercialInvoice',
          documentNumber: 'INV/2026/05/001',
          documentDate: '2026-05-10',
          withholderIdTku: '0029482015507000000000',
          govTreasurerOpt: 'N/A',
          sp2dNumber: null,
          withholdingDate: '2026-05-15',
        },
      ],
    });

    const xlsx = await convertCoretaxXmlToXlsxBuffer(xml);
    expect(xlsx.documentType).toBe('BpuBulk');
    expect(xlsx.sheetNames).toEqual(['BPPU']);
    expect(xlsx.rowCount).toBe(1);

    const rt = await convertDjpXlsxToCoretaxXml(xlsx.buffer);
    expect(rt.documentType).toBe('BpuBulk');
    expect(rt.recordCount).toBe(1);
    expect(rt.xml.trim()).toBe(xml.trim());
  });

  it('round-trips MmPayrollBulk (XML -> XLSX -> XML)', async () => {
    const { xml } = buildBpmpXml({
      tin: '0011223344556677',
      slips: [
        {
          taxPeriodMonth: 11,
          taxPeriodYear: 2026,
          counterpartTin: '3273010101900001',
          ptkpStatus: 'K/1',
          position: 'Software Engineer',
          gross: 15_000_000,
          idTku: '0011223344556677000000',
          withholdingDate: '2026-11-28',
        },
      ],
    });

    const xlsx = await convertCoretaxXmlToXlsxBuffer(xml);
    expect(xlsx.documentType).toBe('MmPayrollBulk');
    expect(xlsx.sheetNames).toEqual(['BPMP']);
    expect(xlsx.rowCount).toBe(1);

    const rt = await convertDjpXlsxToCoretaxXml(xlsx.buffer);
    expect(rt.documentType).toBe('MmPayrollBulk');
    expect(rt.recordCount).toBe(1);
    expect(rt.xml.trim()).toBe(xml.trim());
  });

  it('round-trips Bp21Bulk (XML -> XLSX -> XML)', async () => {
    const { xml } = buildBp21Xml({
      tin: '0011223344556677',
      slips: [
        {
          taxPeriodMonth: 5,
          taxPeriodYear: 2026,
          counterpartTin: '3273010101900002',
          recipientIdTku: '3273010101900002000000',
          ptkpStatus: 'TK/0',
          taxObjectCode: '21-100-07',
          gross: 20_000_000,
          deemed: 50,
          rate: 5,
          document: 'PaymentProof',
          documentNumber: 'PAY/2026/009',
          documentDate: '2026-05-20',
          withholderIdTku: '0011223344556677000000',
          withholdingDate: '2026-05-25',
        },
      ],
    });

    const xlsx = await convertCoretaxXmlToXlsxBuffer(xml);
    expect(xlsx.documentType).toBe('Bp21Bulk');
    expect(xlsx.sheetNames).toEqual(['BP21']);
    expect(xlsx.rowCount).toBe(1);

    const rt = await convertDjpXlsxToCoretaxXml(xlsx.buffer);
    expect(rt.documentType).toBe('Bp21Bulk');
    expect(rt.recordCount).toBe(1);
    expect(rt.xml.trim()).toBe(xml.trim());
  });

  it('handles DATA sheet with English headers, blank spacer rows, END markers, and rejects ambiguous US M/D/YYYY dates', async () => {
    const xlsxBuf = writeXlsxBuffer([
      {
        name: 'DATA',
        rows: [
          ['NPWP Pemotong', '0011223344556677'],
          [],
          [
            'TaxPeriodMonth',
            'TaxPeriodYear',
            'CounterpartTin',
            'StatusTaxExemption',
            'Position',
            'Gross',
            'IDPlaceOfBusinessActivity',
            'WithholdingDate',
          ],
          [],
          [
            11,
            2026,
            '3273010101900001',
            'TK/0',
            'Product Manager',
            10_000_000,
            '0011223344556677000000',
            '28/11/2026',
          ],
          ['END'],
        ],
      },
    ]);

    const res = await convertDjpXlsxToCoretaxXml(xlsxBuf);
    expect(res.documentType).toBe('MmPayrollBulk');
    expect(res.recordCount).toBe(1);
    expect(res.xml).toContain('<Rate>2</Rate>');
    expect(res.xml).toContain('<WithholdingDate>2026-11-28</WithholdingDate>');

    const usDateBuf = writeXlsxBuffer([
      {
        name: 'BPPU',
        rows: [
          ['NPWP Pemotong', '0029482015507000'],
          [
            'TaxPeriodMonth',
            'TaxPeriodYear',
            'CounterpartTin',
            'RecipientIDTKU',
            'TaxObjectCode',
            'TaxBase',
            'Rate',
            'Document',
            'DocumentNumber',
            'DocumentDate',
            'WithholderIDTKU',
            'WithholdingDate',
          ],
          [
            5,
            2026,
            '0112233445566778',
            '0112233445566778000000',
            '24-104-01',
            10_000_000,
            2,
            'CommercialInvoice',
            'INV-1',
            '4/8/2026',
            '0029482015507000000000',
            '2026-05-15',
          ],
        ],
      },
    ]);
    await expect(convertDjpXlsxToCoretaxXml(usDateBuf)).rejects.toThrow(/format US/i);
  });

  it('round-trips BpnrBulk and A1Bulk (XML -> XLSX -> XML)', async () => {
    const bpnrXml = fs
      .readFileSync(path.resolve(import.meta.dirname, '../examples/bpnr-pph26-saas.xml'), 'utf8')
      .trim();
    const bpnrXlsx = await convertCoretaxXmlToXlsxBuffer(bpnrXml);
    expect(bpnrXlsx.documentType).toBe('BpnrBulk');
    expect(bpnrXlsx.sheetNames).toEqual(['BPNR']);
    const bpnrRt = await convertDjpXlsxToCoretaxXml(bpnrXlsx.buffer);
    expect(bpnrRt.documentType).toBe('BpnrBulk');
    expect(bpnrRt.xml.trim()).toBe(bpnrXml);

    const a1Xml = fs
      .readFileSync(path.resolve(import.meta.dirname, '../examples/pph21-bpa1-tahunan.xml'), 'utf8')
      .trim();
    const a1Xlsx = await convertCoretaxXmlToXlsxBuffer(a1Xml);
    expect(a1Xlsx.documentType).toBe('A1Bulk');
    expect(a1Xlsx.sheetNames).toEqual(['BPA1']);
    const a1Rt = await convertDjpXlsxToCoretaxXml(a1Xlsx.buffer);
    expect(a1Rt.documentType).toBe('A1Bulk');
    expect(a1Rt.xml.trim()).toBe(a1Xml);
  });

  it('rejects oversized sparse row indices (> 1,048,576) to prevent OOM DoS and parses colon-separated TIN metadata rows', async () => {
    const buildSparseEvilWorkbook = (sheetXmlBody: string) =>
      writeZipBuffer([
        {
          name: 'xl/workbook.xml',
          data: Buffer.from(
            '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            'utf8',
          ),
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          data: Buffer.from(
            '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
            'utf8',
          ),
        },
        {
          name: 'xl/worksheets/sheet1.xml',
          data: Buffer.from(
            `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetXmlBody}</sheetData></worksheet>`,
            'utf8',
          ),
        },
      ]);

    const oomRowBuf = buildSparseEvilWorkbook(
      '<row r="500000000"><c r="A500000000"><v>1</v></c></row>',
    );
    expect(() => readXlsxBuffer(oomRowBuf)).toThrow(/melebihi batas Excel/i);

    const oomCellRefBuf = buildSparseEvilWorkbook(
      '<row r="1"><c r="A500000000"><v>1</v></c></row>',
    );
    expect(() => readXlsxBuffer(oomCellRefBuf)).toThrow(/melebihi batas Excel/i);

    const colonTinBuf = writeXlsxBuffer([
      {
        name: 'BPNR',
        rows: [
          ['NPWP Pemotong', ':', '0011223344556677'],
          [
            'TaxPeriodMonth',
            'TaxPeriodYear',
            'CounterpartTin',
            'CounterpartReceiptNumber',
            'CounterpartName',
            'CounterpartCountry',
            'CounterpartAddress',
            'TaxCertificate',
            'TaxObjectCode',
            'GrossIncome',
            'Deemed',
            'Rate',
            'Document',
            'DocumentNumber',
            'DocumentDate',
            'WithholdingDate',
            'IDPlaceOfBusinessActivity',
          ],
          [
            5,
            2026,
            'US987654321',
            'DGT-US-2026-01',
            'Global SaaS Inc',
            'USA',
            '500 Market St San Francisco',
            'COD',
            '27-104-01',
            10_000_000,
            100,
            10,
            'CommercialInvoice',
            'INV-US-1',
            '2026-05-10',
            '2026-05-15',
            '0011223344556677000000',
          ],
        ],
      },
    ]);
    const colonRes = await convertDjpXlsxToCoretaxXml(colonTinBuf);
    expect(colonRes.documentType).toBe('BpnrBulk');
    expect(colonRes.xml).toContain('<TIN>0011223344556677</TIN>');
  });
});
