import {
  BPU_DOCUMENTS,
  BPU_GOV_TREASURER_OPTS,
  BPU_TAX_CERTIFICATES,
  TAX_OBJECT_CODE_SET,
} from '../data/tax-codes.js';
import { isValidIsoDate, validateNitku22, validateNpwp16 } from './identifiers.js';
import {
  CoretaxValidationError,
  type BpuBatch,
  type BpuEntry,
  type ValidationIssue,
  type ValidationResult,
} from './types.js';
import {
  asArray,
  centsToXmlString,
  hasIllegalXmlChars,
  parseXmlSafe,
  roundRatioToWholeRupiahCents,
  tryParseDecimalToCents,
  xmlNullableText,
  xmlTag,
  xmlText,
} from './xml-utils.js';

const BPU_CERT_SET = new Set<string>(BPU_TAX_CERTIFICATES);
const BPU_DOC_SET = new Set<string>(BPU_DOCUMENTS);
const GOV_OPT_SET = new Set<string>(BPU_GOV_TREASURER_OPTS);
const TAX_OBJECT_CODE_RE = /^\d{2}-\d{3}-\d{2}$/;

export function validateBpu(batch: BpuBatch): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const tinCheck = validateNpwp16(batch.tin ?? '');
  if (!tinCheck.valid || tinCheck.isZeroPlaceholder) {
    issues.push({
      path: 'tin',
      code: 'INVALID_TIN',
      severity: 'error',
      message: tinCheck.reason ?? 'NPWP pemotong harus 16 digit valid.',
    });
  }

  if (!Array.isArray(batch.slips) || batch.slips.length === 0) {
    issues.push({
      path: 'slips',
      code: 'EMPTY_SLIPS',
      severity: 'error',
      message: 'Batch e-Bupot Unifikasi harus berisi minimal satu bukti potong.',
    });
    return issues;
  }

  batch.slips.forEach((slip, idx) => {
    const p = `slips[${idx}]`;

    if (!Number.isInteger(slip.taxPeriodMonth) || slip.taxPeriodMonth < 1 || slip.taxPeriodMonth > 12) {
      issues.push({
        path: `${p}.taxPeriodMonth`,
        code: 'INVALID_PERIOD_MONTH',
        severity: 'error',
        message: 'Masa pajak (TaxPeriodMonth) harus bilangan bulat 1 s.d. 12.',
      });
    }
    if (!Number.isInteger(slip.taxPeriodYear) || slip.taxPeriodYear < 2024 || slip.taxPeriodYear > 2100) {
      issues.push({
        path: `${p}.taxPeriodYear`,
        code: 'INVALID_PERIOD_YEAR',
        severity: 'error',
        message: 'Tahun pajak (TaxPeriodYear) harus 2024 s.d. 2100.',
      });
    }

    const cpTin = validateNpwp16(slip.counterpartTin ?? '');
    if (!cpTin.valid || cpTin.isZeroPlaceholder) {
      issues.push({
        path: `${p}.counterpartTin`,
        code: 'INVALID_COUNTERPART_TIN',
        severity: 'error',
        message: cpTin.reason ?? 'NPWP/NIK lawan transaksi harus 16 digit valid.',
      });
    }

    const recTku = validateNitku22(
      slip.recipientIdTku ?? '',
      cpTin.valid ? cpTin.normalized : undefined,
    );
    if (!recTku.valid) {
      issues.push({
        path: `${p}.recipientIdTku`,
        code: 'INVALID_RECIPIENT_IDTKU',
        severity: 'error',
        message: recTku.reason ?? 'ID TKU penerima penghasilan harus 22 digit.',
      });
    }

    const cert = (slip.taxCertificate ?? 'N/A').trim();
    if (!BPU_CERT_SET.has(cert)) {
      issues.push({
        path: `${p}.taxCertificate`,
        code: 'INVALID_TAX_CERTIFICATE',
        severity: 'error',
        message: `TaxCertificate "${cert}" harus salah satu dari: ${BPU_TAX_CERTIFICATES.join(', ')}.`,
      });
    }

    const objCode = (slip.taxObjectCode ?? '').trim();
    if (!TAX_OBJECT_CODE_RE.test(objCode)) {
      issues.push({
        path: `${p}.taxObjectCode`,
        code: 'INVALID_TAX_OBJECT_CODE',
        severity: 'error',
        message: 'Kode Objek Pajak harus berformat NN-NNN-NN (contoh: 24-104-01).',
      });
    } else if (!TAX_OBJECT_CODE_SET.has(objCode)) {
      issues.push({
        path: `${p}.taxObjectCode`,
        code: 'UNKNOWN_TAX_OBJECT_CODE',
        severity: 'warning',
        message: `Kode Objek Pajak "${objCode}" belum ada di katalog bawaan — pastikan cocok dengan sheet REF templat BPPU DJP.`,
      });
    }

    const taxBaseRes = tryParseDecimalToCents(slip.taxBase);
    if (!taxBaseRes.ok) {
      issues.push({
        path: `${p}.taxBase`,
        code: taxBaseRes.code,
        severity: 'error',
        message: taxBaseRes.message,
      });
    } else if (taxBaseRes.cents <= 0n) {
      issues.push({
        path: `${p}.taxBase`,
        code: 'NON_POSITIVE_TAX_BASE',
        severity: 'error',
        message: 'DPP (TaxBase) bukti potong harus lebih besar dari 0.',
      });
    }

    const rateRes = tryParseDecimalToCents(slip.rate);
    if (!rateRes.ok) {
      issues.push({
        path: `${p}.rate`,
        code: rateRes.code,
        severity: 'error',
        message: rateRes.message,
      });
    } else if (rateRes.cents > 10000n) {
      issues.push({
        path: `${p}.rate`,
        code: 'RATE_OUT_OF_RANGE',
        severity: 'error',
        message: 'Tarif pemotongan (Rate) harus berada antara 0 dan 100 persen.',
      });
    }

    const docType = (slip.document ?? '').trim();
    if (!BPU_DOC_SET.has(docType)) {
      issues.push({
        path: `${p}.document`,
        code: 'INVALID_DOCUMENT_TYPE',
        severity: 'error',
        message: `Jenis dokumen dasar "${docType}" tidak termasuk enum BPPU DJP.`,
      });
    }

    const docNum = (slip.documentNumber ?? '').trim();
    if (!docNum || docNum.length > 200 || hasIllegalXmlChars(docNum)) {
      issues.push({
        path: `${p}.documentNumber`,
        code: 'INVALID_DOCUMENT_NUMBER',
        severity: 'error',
        message: 'Nomor dokumen dasar wajib diisi (1-200 karakter tanpa karakter kontrol XML).',
      });
    }

    if (!isValidIsoDate(slip.documentDate ?? '')) {
      issues.push({
        path: `${p}.documentDate`,
        code: 'INVALID_DOCUMENT_DATE',
        severity: 'error',
        message: 'Tanggal dokumen dasar harus berformat YYYY-MM-DD yang valid.',
      });
    }

    const whTku = validateNitku22(
      slip.withholderIdTku ?? '',
      tinCheck.valid ? tinCheck.normalized : undefined,
    );
    if (!whTku.valid) {
      issues.push({
        path: `${p}.withholderIdTku`,
        code: 'INVALID_WITHHOLDER_IDTKU',
        severity: 'error',
        message: whTku.reason ?? 'ID TKU pemotong harus 22 digit dan diawali NPWP pemotong.',
      });
    }

    const govOpt = (slip.govTreasurerOpt ?? 'N/A').trim();
    if (!GOV_OPT_SET.has(govOpt)) {
      issues.push({
        path: `${p}.govTreasurerOpt`,
        code: 'INVALID_GOV_TREASURER_OPT',
        severity: 'error',
        message: 'GovTreasurerOpt harus N/A, Imprest, atau Direct.',
      });
    }
    const sp2d = slip.sp2dNumber?.trim() ?? '';
    if (govOpt !== 'N/A' && !sp2d) {
      issues.push({
        path: `${p}.sp2dNumber`,
        code: 'MISSING_SP2D_NUMBER',
        severity: 'error',
        message: 'SP2DNumber wajib diisi apabila GovTreasurerOpt bukan N/A.',
      });
    }
    if (sp2d && hasIllegalXmlChars(sp2d)) {
      issues.push({
        path: `${p}.sp2dNumber`,
        code: 'ILLEGAL_XML_CHAR',
        severity: 'error',
        message: 'SP2DNumber mengandung karakter kontrol XML tidak valid.',
      });
    }

    if (!isValidIsoDate(slip.withholdingDate ?? '')) {
      issues.push({
        path: `${p}.withholdingDate`,
        code: 'INVALID_WITHHOLDING_DATE',
        severity: 'error',
        message: 'Tanggal pemotongan (WithholdingDate) harus berformat YYYY-MM-DD yang valid.',
      });
    } else if (
      Number.isInteger(slip.taxPeriodMonth) &&
      Number.isInteger(slip.taxPeriodYear)
    ) {
      const whYm = Number(slip.withholdingDate.slice(0, 4)) * 12 + Number(slip.withholdingDate.slice(5, 7));
      const periodYm = slip.taxPeriodYear * 12 + slip.taxPeriodMonth;
      if (whYm < periodYm) {
        issues.push({
          path: `${p}.withholdingDate`,
          code: 'WITHHOLDING_BEFORE_PERIOD',
          severity: 'error',
          message: 'Tanggal pemotongan (WithholdingDate) tidak boleh mendahului masa pajak.',
        });
      }
    }
  });

  return issues;
}

export function validateBpuBatch(batch: BpuBatch): ValidationResult {
  const issues = validateBpu(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return { valid: errors.length === 0, errors, warnings };
}

export interface BpuBuildOutput {
  xml: string;
  count: number;
  totalTaxBase: string;
  totalWithheldPph: string;
  warnings: ValidationIssue[];
}

export function buildBpuBulkXml(batch: BpuBatch): BpuBuildOutput {
  const issues = validateBpu(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  if (errors.length > 0) {
    throw new CoretaxValidationError(
      `Validasi e-Bupot Unifikasi (BPPU) gagal dengan ${errors.length} galat.`,
      issues,
    );
  }

  let totalTaxBaseCents = 0n;
  let totalWithheldCents = 0n;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<BpuBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    xmlTag('TIN', batch.tin.trim(), '\t'),
    '\t<ListOfBpu>',
  ];

  for (const slip of batch.slips) {
    const baseRes = tryParseDecimalToCents(slip.taxBase);
    const rateRes = tryParseDecimalToCents(slip.rate);
    const baseCents = baseRes.ok ? baseRes.cents : 0n;
    const rateCents = rateRes.ok ? rateRes.cents : 0n;

    totalTaxBaseCents += baseCents;
    totalWithheldCents += roundRatioToWholeRupiahCents(baseCents, rateCents, 10000n);

    const sp2dVal = slip.sp2dNumber && slip.sp2dNumber.trim() !== '' ? slip.sp2dNumber.trim() : null;

    lines.push('\t\t<Bpu>');
    lines.push(xmlTag('TaxPeriodMonth', String(slip.taxPeriodMonth), '\t\t\t'));
    lines.push(xmlTag('TaxPeriodYear', String(slip.taxPeriodYear), '\t\t\t'));
    lines.push(xmlTag('CounterpartTin', slip.counterpartTin.trim(), '\t\t\t'));
    lines.push(
      xmlTag('IDPlaceOfBusinessActivityOfIncomeRecipient', slip.recipientIdTku.trim(), '\t\t\t'),
    );
    lines.push(xmlTag('TaxCertificate', (slip.taxCertificate ?? 'N/A').trim(), '\t\t\t'));
    lines.push(xmlTag('TaxObjectCode', slip.taxObjectCode.trim(), '\t\t\t'));
    lines.push(xmlTag('TaxBase', centsToXmlString(baseCents), '\t\t\t'));
    lines.push(xmlTag('Rate', centsToXmlString(rateCents), '\t\t\t'));
    lines.push(xmlTag('Document', slip.document.trim(), '\t\t\t'));
    lines.push(xmlTag('DocumentNumber', slip.documentNumber.trim(), '\t\t\t'));
    lines.push(xmlTag('DocumentDate', slip.documentDate.trim(), '\t\t\t'));
    lines.push(xmlTag('IDPlaceOfBusinessActivity', slip.withholderIdTku.trim(), '\t\t\t'));
    lines.push(xmlTag('GovTreasurerOpt', (slip.govTreasurerOpt ?? 'N/A').trim(), '\t\t\t'));
    lines.push(xmlTag('SP2DNumber', sp2dVal, '\t\t\t', { nillable: true }));
    lines.push(xmlTag('WithholdingDate', slip.withholdingDate.trim(), '\t\t\t'));
    lines.push('\t\t</Bpu>');
  }

  lines.push('\t</ListOfBpu>');
  lines.push('</BpuBulk>');

  return {
    xml: lines.join('\n'),
    count: batch.slips.length,
    totalTaxBase: centsToXmlString(totalTaxBaseCents),
    totalWithheldPph: centsToXmlString(totalWithheldCents),
    warnings,
  };
}

export function parseBpuBulkXml(xml: string): BpuBatch {
  const parsed = parseXmlSafe(xml);
  const root = parsed['BpuBulk'] as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') {
    throw new Error('Root element <BpuBulk> tidak ditemukan.');
  }
  const tin = xmlText(root['TIN']);
  const listContainer = root['ListOfBpu'] as Record<string, unknown> | undefined;
  const rawSlips = asArray(
    listContainer?.['Bpu'] as Record<string, unknown> | Record<string, unknown>[] | undefined,
  );

  const slips: BpuEntry[] = rawSlips.map((b) => ({
    taxPeriodMonth: Number(xmlText(b['TaxPeriodMonth'])),
    taxPeriodYear: Number(xmlText(b['TaxPeriodYear'])),
    counterpartTin: xmlText(b['CounterpartTin']),
    recipientIdTku: xmlText(b['IDPlaceOfBusinessActivityOfIncomeRecipient']),
    taxCertificate: xmlText(b['TaxCertificate']) || 'N/A',
    taxObjectCode: xmlText(b['TaxObjectCode']),
    taxBase: xmlText(b['TaxBase']),
    rate: xmlText(b['Rate']),
    document: xmlText(b['Document']),
    documentNumber: xmlText(b['DocumentNumber']),
    documentDate: xmlText(b['DocumentDate']),
    withholderIdTku: xmlText(b['IDPlaceOfBusinessActivity']),
    govTreasurerOpt: (xmlText(b['GovTreasurerOpt']) || 'N/A') as BpuEntry['govTreasurerOpt'],
    sp2dNumber: xmlNullableText(b['SP2DNumber']),
    withholdingDate: xmlText(b['WithholdingDate']),
  }));

  return { tin, slips };
}
