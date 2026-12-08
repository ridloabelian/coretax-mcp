import { describe, expect, it } from 'vitest';
import {
  buildBpuBulkXml,
  parseBpuBulkXml,
  validateBpuBatch,
} from '../src/index.js';

describe('e-Bupot Unifikasi (BpuBulk)', () => {
  it('generates BpuBulk XML with SP2DNumber xsi:nil="true" and round-trips preserving leading zeros', () => {
    const out = buildBpuBulkXml({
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

    expect(out.count).toBe(1);
    expect(out.totalTaxBase).toBe('10000000');
    expect(out.totalWithheldPph).toBe('200000');
    expect(out.xml).toContain('<BpuBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">');
    expect(out.xml).toContain('<SP2DNumber xsi:nil="true"/>');

    const parsed = parseBpuBulkXml(out.xml);
    expect(parsed.tin).toBe('0029482015507000');
    expect(parsed.slips[0]?.sp2dNumber).toBeNull();
    expect(validateBpuBatch(parsed).valid).toBe(true);
  });

  it('rejects withholdingDate earlier than tax period and mismatched NITKU prefix', () => {
    const res = validateBpuBatch({
      tin: '0029482015507000',
      slips: [
        {
          taxPeriodMonth: 6,
          taxPeriodYear: 2026,
          counterpartTin: '0112233445566778',
          recipientIdTku: '9999999999999999000000',
          taxObjectCode: '28-403-02',
          taxBase: 50_000_000,
          rate: 10,
          document: 'Contract',
          documentNumber: 'KONTRAK-01',
          documentDate: '2026-05-01',
          withholderIdTku: '0029482015507000000000',
          withholdingDate: '2026-05-31',
        },
      ],
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_RECIPIENT_IDTKU')).toBe(true);
    expect(res.errors.some((e) => e.code === 'WITHHOLDING_BEFORE_PERIOD')).toBe(true);
  });
});
