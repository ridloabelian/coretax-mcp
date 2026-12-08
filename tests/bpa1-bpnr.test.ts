import { describe, expect, it } from 'vitest';
import {
  buildBpa1Xml,
  parseBpa1Xml,
  validateBpa1Batch,
} from '../src/core/bpa1.js';
import {
  buildBpnrBulkXml,
  parseBpnrBulkXml,
  validateBpnrBatch,
} from '../src/core/bpnr.js';
import {
  BPNR_CODE_SET,
  BPNR_TAX_CERTIFICATES,
  BPPU_CODE_SET,
  TAX_OBJECT_CODES,
  TAX_OBJECT_CODE_SET,
} from '../src/data/tax-codes.js';

describe('PPh 21 BPA1 (A1Bulk), PPh 26 BPNR (BpnrBulk) & DJP KOP Catalog', () => {
  it('loads 240+ deduplicated DJP KOP entries with BPPU, BPNR, and PPh 21 coverage', () => {
    expect(TAX_OBJECT_CODES.length).toBeGreaterThanOrEqual(240);
    expect(TAX_OBJECT_CODE_SET.size).toBe(TAX_OBJECT_CODES.length);

    const expectedPph21 = [
      '21-100-01',
      '21-100-13',
      '21-100-18',
      '21-100-24',
      '21-100-32',
      '21-100-35',
    ];
    for (const code of expectedPph21) {
      expect(TAX_OBJECT_CODE_SET.has(code)).toBe(true);
    }

    expect(TAX_OBJECT_CODE_SET.has('27-100-99')).toBe(true);
    expect(BPPU_CODE_SET.has('24-104-01')).toBe(true);
    expect(BPPU_CODE_SET.has('22-100-07')).toBe(true);
    expect(BPNR_CODE_SET.has('27-104-01')).toBe(true);
    expect(BPNR_CODE_SET.has('27-100-99')).toBe(true);
    expect(BPNR_CODE_SET.has('28-403-02')).toBe(true);
    expect(BPNR_TAX_CERTIFICATES).toEqual(['N/A', 'COD', 'DTP', 'ETC']);
  });

  it('builds BPA1 full-year & partial-year XML with exact 27 ordered tags and round-trips', () => {
    const fullYear = buildBpa1Xml({
      tin: '0011223344556677',
      slips: [
        {
          taxPeriodMonthStart: 1,
          taxPeriodMonthEnd: 12,
          taxPeriodYear: 2026,
          counterpartTin: '3273010101900001',
          ptkpStatus: 'TK/0',
          position: 'Principal Engineer',
          salaryPensionJhtTht: 120_000_000,
          tantiemBonusThr: 20_000_000,
          pensionContributionJhtThtFee: 2_400_000,
          zakat: 1_200_000,
          article21IncomeTax: 4_000_000,
          idTku: '0011223344556677000000',
          withholdingDate: '2026-12-31',
        },
      ],
    });

    expect(fullYear.count).toBe(1);
    expect(fullYear.totalGross).toBe('140000000');
    // Annual gross 140M - biayaJabatan 6M - pension 2.4M - zakat 1.2M = 130.4M; - PTKP 54M = 76.4M PKP
    // Layer 1: 60M * 5% = 3M; Layer 2: 16.4M * 15% = 2.46M => 5,460,000 annual; - 4M prior = 1,460,000 kurang bayar
    expect(fullYear.totalAnnualPph21).toBe('5460000');
    expect(fullYear.totalPriorWithheld).toBe('4000000');
    expect(fullYear.totalDecemberSettlement).toBe('1460000');
    expect(fullYear.slipsSummary[0]?.status).toBe('kurang_bayar');

    expect(fullYear.xml).toContain('<A1Bulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">');
    expect(fullYear.xml).toContain('<CounterpartPassport xsi:nil="true"/>');
    expect(fullYear.xml).toContain('<PrevWhTaxSlip xsi:nil="true"/>');
    expect(fullYear.xml).toContain('<StatusOfWithholding>FullYear</StatusOfWithholding>');
    expect(fullYear.xml).toContain('<NumberOfMonths>0</NumberOfMonths>');

    const tagMatches = [...fullYear.xml.matchAll(/^\t{3}<([A-Za-z0-9]+)(?: [^>]*)?>/gm)].map(
      (m) => m[1],
    );
    expect(tagMatches).toEqual([
      'WorkForSecondEmployer',
      'TaxPeriodMonthStart',
      'TaxPeriodMonthEnd',
      'TaxPeriodYear',
      'CounterpartOpt',
      'CounterpartPassport',
      'CounterpartTin',
      'TaxExemptOpt',
      'StatusOfWithholding',
      'CounterpartPosition',
      'TaxObjectCode',
      'NumberOfMonths',
      'SalaryPensionJhtTht',
      'GrossUpOpt',
      'IncomeTaxBenefit',
      'OtherBenefit',
      'Honorarium',
      'InsurancePaidByEmployer',
      'Natura',
      'TantiemBonusThr',
      'PensionContributionJhtThtFee',
      'Zakat',
      'PrevWhTaxSlip',
      'TaxCertificate',
      'Article21IncomeTax',
      'IDPlaceOfBusinessActivity',
      'WithholdingDate',
    ]);

    const parsedFull = parseBpa1Xml(fullYear.xml);
    expect(validateBpa1Batch(parsedFull).valid).toBe(true);
    expect(parsedFull.slips[0]?.counterpartPassport).toBeNull();
    expect(parsedFull.slips[0]?.prevWhTaxSlip).toBeNull();

    // Partial-year employee (April-Dec = 9 months -> biaya jabatan max 4,500,000) & lebih bayar
    const partialYear = buildBpa1Xml({
      tin: '0011223344556677',
      slips: [
        {
          taxPeriodMonthStart: 4,
          taxPeriodMonthEnd: 12,
          taxPeriodYear: 2026,
          counterpartTin: '3273010101900009',
          ptkpStatus: 'K/1',
          statusOfWithholding: 'Annualized',
          position: 'Product Manager',
          salaryPensionJhtTht: 90_000_000,
          article21IncomeTax: 2_000_000,
          idTku: '0011223344556677000000',
          withholdingDate: '2026-12-31',
        },
      ],
    });
    expect(partialYear.xml).toContain('<StatusOfWithholding>Annualized</StatusOfWithholding>');
    expect(partialYear.xml).toContain('<NumberOfMonths>9</NumberOfMonths>');
    // 90M - 4.5M biaya jabatan = 85.5M neto; - 63M PTKP K/1 = 22.5M PKP -> 5% = 1,125,000; - 2M prior = -875,000
    expect(partialYear.totalAnnualPph21).toBe('1125000');
    expect(partialYear.totalDecemberSettlement).toBe('-875000');
    expect(partialYear.slipsSummary[0]?.status).toBe('lebih_bayar');

    const parsedPartial = parseBpa1Xml(partialYear.xml);
    expect(validateBpa1Batch(parsedPartial).valid).toBe(true);
  });

  it('rejects invalid BPA1 period range, withholding before end period, and foreign without passport', () => {
    const res = validateBpa1Batch({
      tin: '0011223344556677',
      slips: [
        {
          taxPeriodMonthStart: 8,
          taxPeriodMonthEnd: 6,
          taxPeriodYear: 2026,
          counterpartOpt: 'Foreign',
          counterpartTin: '3273010101900001',
          ptkpStatus: 'TK/0',
          position: 'Advisor',
          salaryPensionJhtTht: 50_000_000,
          article21IncomeTax: 0,
          idTku: '0011223344556677000000',
          withholdingDate: '2026-05-20',
        },
      ],
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_PERIOD_RANGE')).toBe(true);
    expect(res.errors.some((e) => e.code === 'MISSING_PASSPORT')).toBe(true);
    expect(res.errors.some((e) => e.code === 'WITHHOLDING_BEFORE_PERIOD')).toBe(true);
  });

  it('builds BPNR XML for foreign SaaS COD treaty (10%) vs statutory 20% and DTP, and round-trips', () => {
    const out = buildBpnrBulkXml({
      tin: '0029482015507000',
      slips: [
        {
          taxPeriodMonth: 5,
          taxPeriodYear: 2026,
          counterpartTin: '201512345K',
          counterpartReceiptNumber: 'SKD-SG-2026-0042',
          counterpartName: 'CloudScale Asia Pte. Ltd.',
          counterpartCountry: 'SGP',
          counterpartAddress: '10 Marina Boulevard, Singapore 018983',
          taxCertificate: 'COD',
          taxObjectCode: '27-103-01',
          grossIncome: 100_000_000,
          deemed: 100,
          rate: 10,
          document: 'CommercialInvoice',
          documentNumber: 'INV-SG-2026-05',
          documentDate: '2026-05-05',
          govTreasurerOpt: 'N/A',
          withholdingDate: '2026-05-25',
          withholderIdTku: '0029482015507000000000',
        },
        {
          taxPeriodMonth: 5,
          taxPeriodYear: 2026,
          counterpartTin: '94-3123456',
          counterpartName: 'US Cloud Vendor Inc.',
          counterpartCountry: 'USA',
          counterpartAddress: '548 Market St, San Francisco, CA',
          taxCertificate: 'N/A',
          taxObjectCode: '27-104-01',
          grossIncome: 50_000_000,
          rate: 20,
          document: 'CommercialInvoice',
          documentNumber: 'INV-US-2026-09',
          documentDate: '2026-05-12',
          withholdingDate: '2026-05-25',
          withholderIdTku: '0029482015507000000000',
        },
        {
          taxPeriodMonth: 5,
          taxPeriodYear: 2026,
          counterpartTin: 'GB99887766',
          counterpartName: 'UK Partner Ltd.',
          counterpartCountry: 'GBR',
          counterpartAddress: '1 Canada Square, London',
          taxCertificate: 'DTP',
          taxObjectCode: '27-104-02',
          grossIncome: 25_000_000,
          rate: 20,
          document: 'Contract',
          documentNumber: 'CTR-UK-2026-01',
          documentDate: '2026-05-01',
          withholdingDate: '2026-05-25',
          withholderIdTku: '0029482015507000000000',
        },
      ],
    });

    expect(out.count).toBe(3);
    expect(out.totalGrossIncome).toBe('175000000');
    // 100M * 10% (COD) + 50M * 20% (statutory) + 0 (DTP) = 20,000,000
    expect(out.totalWithheldPph26).toBe('20000000');
    expect(out.xml).toContain('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
    expect(out.xml).toContain('<BpnrBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">');
    expect(out.xml).toContain('<CounterpartReceiptNumber>SKD-SG-2026-0042</CounterpartReceiptNumber>');
    expect(out.xml).toContain('<CounterpartReceiptNumber xsi:nil="true"/>');
    expect(out.xml).toContain('<SP2DNumber xsi:nil="true"/>');

    const firstSlipXml = out.xml.split('</Bpnr>')[0]!;
    const tagMatches = [...firstSlipXml.matchAll(/^\t{3}<([A-Za-z0-9]+)(?: [^>]*)?>/gm)].map(
      (m) => m[1],
    );
    expect(tagMatches).toEqual([
      'TaxPeriodMonth',
      'TaxPeriodYear',
      'CounterpartTin',
      'CounterpartReceiptNumber',
      'CounterpartName',
      'CounterpartCountry',
      'CounterpartAddress',
      'CounterpartDob',
      'CounterpartBirthCity',
      'CounterpartPassport',
      'CounterpartKitas',
      'TaxCertificate',
      'TaxObjectCode',
      'GrossIncome',
      'Deemed',
      'Rate',
      'Document',
      'DocumentNumber',
      'DocumentDate',
      'GovTreasurerOpt',
      'SP2DNumber',
      'WithholdingDate',
      'IDPlaceOfBusinessActivity',
    ]);

    const parsed = parseBpnrBulkXml(out.xml);
    expect(parsed.slips).toHaveLength(3);
    expect(parsed.slips[0]?.counterpartReceiptNumber).toBe('SKD-SG-2026-0042');
    expect(parsed.slips[1]?.counterpartReceiptNumber).toBeNull();
    expect(parsed.slips[1]?.deemed).toBe('100');
    expect(validateBpnrBatch(parsed).valid).toBe(true);
  });

  it('rejects IDN country and missing COD receipt number in BPNR, and warns on non-BPNR code', () => {
    const res = validateBpnrBatch({
      tin: '0029482015507000',
      slips: [
        {
          taxPeriodMonth: 5,
          taxPeriodYear: 2026,
          counterpartTin: 'TAX-ID-999',
          counterpartName: 'Domestic Entity',
          counterpartCountry: 'IDN',
          counterpartAddress: 'Jakarta',
          taxCertificate: 'COD',
          counterpartReceiptNumber: null,
          taxObjectCode: '24-104-01', // valid format, but forBpnr=false
          grossIncome: 10_000_000,
          rate: 20,
          document: 'CommercialInvoice',
          documentNumber: 'INV-01',
          documentDate: '2026-05-01',
          withholdingDate: '2026-04-30',
          withholderIdTku: '0029482015507000000000',
        },
      ],
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'COUNTERPART_COUNTRY_IDN')).toBe(true);
    expect(res.errors.some((e) => e.code === 'MISSING_COD_RECEIPT_NUMBER')).toBe(true);
    expect(res.errors.some((e) => e.code === 'WITHHOLDING_BEFORE_PERIOD')).toBe(true);
    expect(res.warnings.some((w) => w.code === 'UNKNOWN_TAX_OBJECT_CODE')).toBe(true);
  });

  it('handles BPNR deemed rounding, SP2D government treasurer validation, and BPA1 all-7 gross components', () => {
    // 10 * 25% * 20% = 0.5 -> whole-rupiah half-up = 1
    const deemedOut = buildBpnrBulkXml({
      tin: '0029482015507000',
      slips: [
        {
          taxPeriodMonth: 7,
          taxPeriodYear: 2026,
          counterpartTin: 'SG-889900',
          counterpartName: 'Asset Seller Pte Ltd',
          counterpartCountry: 'SGP',
          counterpartAddress: '10 Anson Rd, Singapore',
          taxCertificate: 'N/A',
          taxObjectCode: '27-100-05',
          grossIncome: 10,
          deemed: 25,
          rate: 20,
          document: 'DeedOfEngagement',
          documentNumber: 'AKTA-2026-07',
          documentDate: '2026-07-02',
          govTreasurerOpt: 'Direct',
          sp2dNumber: 'SP2D-2026-009',
          withholdingDate: '2026-07-10',
          withholderIdTku: '0029482015507000000000',
        },
      ],
    });
    expect(deemedOut.totalWithheldPph26).toBe('1');
    expect(deemedOut.xml).toContain('<SP2DNumber>SP2D-2026-009</SP2DNumber>');

    const missingSp2d = validateBpnrBatch({
      tin: '0029482015507000',
      slips: [
        {
          taxPeriodMonth: 7,
          taxPeriodYear: 2026,
          counterpartTin: 'SG-889900',
          counterpartName: 'Asset Seller Pte Ltd',
          counterpartCountry: 'SGP',
          counterpartAddress: '10 Anson Rd, Singapore',
          taxCertificate: 'N/A',
          taxObjectCode: '27-100-05',
          grossIncome: 10_000_000,
          deemed: 25,
          rate: 20,
          document: 'Contract',
          documentNumber: 'K-1',
          documentDate: '2026-07-02',
          govTreasurerOpt: 'Imprest',
          withholdingDate: '2026-07-10',
          withholderIdTku: '0029482015507000000000',
        },
      ],
    });
    expect(missingSp2d.valid).toBe(false);
    expect(missingSp2d.errors.some((e) => e.code === 'MISSING_SP2D_NUMBER')).toBe(true);

    const fullComponents = buildBpa1Xml({
      tin: '0011223344556677',
      slips: [
        {
          workForSecondEmployer: 'Yes',
          taxPeriodMonthStart: 1,
          taxPeriodMonthEnd: 12,
          taxPeriodYear: 2026,
          counterpartOpt: 'Foreign',
          counterpartPassport: 'XP998877',
          counterpartTin: '3273010101900005',
          ptkpStatus: 'K/0',
          position: 'VP Engineering',
          salaryPensionJhtTht: 100_000_000,
          grossUpOpt: 'Yes',
          incomeTaxBenefit: 5_000_000,
          otherBenefit: 10_000_000,
          honorarium: 2_000_000,
          insurancePaidByEmployer: 3_000_000,
          natura: 4_000_000,
          tantiemBonusThr: 16_000_000,
          pensionContributionJhtThtFee: 2_000_000,
          zakat: 1_000_000,
          prevWhTaxSlip: 'BPA1-PREV-001',
          article21IncomeTax: 5_000_000,
          idTku: '0011223344556677000000',
          withholdingDate: '2026-12-31',
        },
      ],
    });
    expect(fullComponents.totalGross).toBe('140000000');
    expect(fullComponents.xml).toContain('<CounterpartPassport>XP998877</CounterpartPassport>');
    expect(fullComponents.xml).toContain('<PrevWhTaxSlip>BPA1-PREV-001</PrevWhTaxSlip>');
    expect(() => parseBpa1Xml('<WrongRoot/>')).toThrow();
    expect(() => parseBpnrBulkXml('<WrongRoot/>')).toThrow();
  });
});
