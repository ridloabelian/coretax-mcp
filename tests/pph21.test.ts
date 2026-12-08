import { describe, expect, it } from 'vitest';
import {
  buildBp21Xml,
  buildBpmpXml,
  calculatePph21Daily,
  calculatePph21DecemberReconciliation,
  calculatePph21NonEmployee,
  calculatePph21TerMonthly,
  lookupTerRateBps,
  parseBp21Xml,
  parseBpmpXml,
  TER_MONTHLY_A,
  TER_MONTHLY_B,
  TER_MONTHLY_C,
  validateBp21Batch,
  validateBpmpBatch,
} from '../src/index.js';

describe('PPh 21 Calculators & Coretax XML (PP 58/2023 + PMK 168/2023)', () => {
  it('checks every single TER Category A, B, and C bracket boundary (maxGross and maxGross + 1)', () => {
    const cases: Array<['A' | 'B' | 'C', typeof TER_MONTHLY_A]> = [
      ['A', TER_MONTHLY_A],
      ['B', TER_MONTHLY_B],
      ['C', TER_MONTHLY_C],
    ];
    for (const [cat, brackets] of cases) {
      for (let i = 0; i < brackets.length; i += 1) {
        const br = brackets[i]!;
        expect(lookupTerRateBps(cat, br.minGross)).toBe(br.rateBps);
        if (br.maxGross !== null) {
          expect(lookupTerRateBps(cat, br.maxGross)).toBe(br.rateBps);
          const next = brackets[i + 1]!;
          expect(lookupTerRateBps(cat, br.maxGross + 1)).toBe(next.rateBps);
        }
      }
    }
  });

  it('computes TER monthly, gross-up, non-employee 50%, daily, and December reconciliation', () => {
    const m = calculatePph21TerMonthly({ grossMonthly: 10_000_000, ptkpStatus: 'TK/0' });
    expect(m.terCategory).toBe('A');
    expect(m.ratePercent).toBe(2);
    expect(m.pph21).toBe(200_000);
    expect(m.takeHomePay).toBe(9_800_000);

    const gu = calculatePph21TerMonthly({
      grossMonthly: 10_000_000,
      ptkpStatus: 'TK/0',
      grossUp: true,
    });
    expect(gu.grossUpApplied).toBe(true);
    expect(gu.takeHomePay).toBeGreaterThanOrEqual(10_000_000);

    const decKurang = calculatePph21DecemberReconciliation({
      annualGross: 120_000_000,
      ptkpStatus: 'TK/0',
      withheldJanNov: 2_200_000,
    });
    expect(decKurang.biayaJabatan).toBe(6_000_000);
    expect(decKurang.pkpAnnual).toBe(60_000_000);
    expect(decKurang.annualPph21).toBe(3_000_000);
    expect(decKurang.pph21December).toBe(800_000);
    expect(decKurang.status).toBe('kurang_bayar');

    const decLebih = calculatePph21DecemberReconciliation({
      annualGross: 120_000_000,
      ptkpStatus: 'TK/0',
      withheldJanNov: 3_500_000,
    });
    expect(decLebih.status).toBe('lebih_bayar');
    expect(decLebih.pph21December).toBe(-500_000);

    const ne = calculatePph21NonEmployee(20_000_000);
    expect(ne.dpp).toBe(10_000_000);
    expect(ne.pph21).toBe(500_000);

    expect(calculatePph21Daily(450_000, 1).pph21).toBe(0);
    expect(calculatePph21Daily(1_000_000, 1).pph21).toBe(5_000);
    expect(calculatePph21Daily(3_000_000, 1).pph21).toBe(75_000);
  });

  it('generates MmPayrollBulk (BPMP) XML with auto TER & December warning and round-trips', () => {
    const out = buildBpmpXml({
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
    expect(out.xml).toContain('<MmPayrollBulk');
    expect(out.xml).toContain('<CounterpartPassport xsi:nil="true"/>');
    expect(out.xml).toContain('<Rate>6</Rate>'); // K/1 = Cat B, 15,000,000 -> 6%
    expect(out.totalPph21).toBe('900000');

    const parsed = parseBpmpXml(out.xml);
    expect(parsed.slips[0]?.counterpartPassport).toBeNull();
    expect(validateBpmpBatch(parsed).valid).toBe(true);

    const decWarn = validateBpmpBatch({
      tin: '0011223344556677',
      slips: [
        {
          taxPeriodMonth: 12,
          taxPeriodYear: 2026,
          counterpartTin: '3273010101900001',
          ptkpStatus: 'TK/0',
          position: 'Staff',
          gross: 8_000_000,
          idTku: '0011223344556677000000',
          withholdingDate: '2026-12-20',
        },
      ],
    });
    expect(decWarn.valid).toBe(true);
    expect(decWarn.warnings.some((w) => w.code === 'DECEMBER_USES_BPA1')).toBe(true);
  });

  it('generates Bp21Bulk (BP21) XML for non-employees and round-trips', () => {
    const out = buildBp21Xml({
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
    expect(out.xml).toContain('<Bp21Bulk');
    expect(out.totalPph21).toBe('500000');

    const parsed = parseBp21Xml(out.xml);
    expect(validateBp21Batch(parsed).valid).toBe(true);
  });
});
