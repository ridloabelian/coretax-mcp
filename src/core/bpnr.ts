import { COUNTRIES } from '../data/djp-reference.js';
import {
  BPNR_CODE_SET,
  BPNR_TAX_CERTIFICATES,
  BPU_DOCUMENTS,
  BPU_GOV_TREASURER_OPTS,
} from '../data/tax-codes.js';
import { isValidIsoDate, validateNitku22, validateNpwp16 } from './identifiers.js';
import {
  CoretaxValidationError,
  type BpnrBatch,
  type BpnrEntry,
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

const BPNR_CERT_SET = new Set<string>(BPNR_TAX_CERTIFICATES);
const BPU_DOC_SET = new Set<string>(BPU_DOCUMENTS);
const GOV_OPT_SET = new Set<string>(BPU_GOV_TREASURER_OPTS);
const TAX_OBJECT_CODE_RE = /^\d{2}-\d{3}-\d{2}$/;

function checkOptionalTextField(
  issues: ValidationIssue[],
  path: string,
  value: string | null | undefined,
  label: string,
): void {
  const trimmed = value?.trim() ?? '';
  if (trimmed && hasIllegalXmlChars(trimmed)) {
    issues.push({
      path,
      code: 'ILLEGAL_XML_CHAR',
      severity: 'error',
      message: `${label} mengandung karakter kontrol XML tidak valid.`,
    });
  }
}

export function validateBpnr(batch: BpnrBatch): ValidationIssue[] {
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
      message: 'Batch BPNR PPh 26/Luar Negeri harus berisi minimal satu bukti potong.',
    });
    return issues;
  }

  batch.slips.forEach((slip, idx) => {
    const p = `slips[${idx}]`;

    if (
      !Number.isInteger(slip.taxPeriodMonth) ||
      slip.taxPeriodMonth < 1 ||
      slip.taxPeriodMonth > 12
    ) {
      issues.push({
        path: `${p}.taxPeriodMonth`,
        code: 'INVALID_PERIOD_MONTH',
        severity: 'error',
        message: 'Masa pajak (TaxPeriodMonth) harus bilangan bulat 1 s.d. 12.',
      });
    }
    if (
      !Number.isInteger(slip.taxPeriodYear) ||
      slip.taxPeriodYear < 2024 ||
      slip.taxPeriodYear > 2100
    ) {
      issues.push({
        path: `${p}.taxPeriodYear`,
        code: 'INVALID_PERIOD_YEAR',
        severity: 'error',
        message: 'Tahun pajak (TaxPeriodYear) harus 2024 s.d. 2100.',
      });
    }

    const cpTin = (slip.counterpartTin ?? '').trim();
    if (!cpTin || cpTin.length > 100 || hasIllegalXmlChars(cpTin)) {
      issues.push({
        path: `${p}.counterpartTin`,
        code: 'INVALID_COUNTERPART_TIN',
        severity: 'error',
        message: 'TIN/Tax ID luar negeri penerima (CounterpartTin) wajib diisi (1-100 karakter).',
      });
    }

    const cert = (slip.taxCertificate ?? 'N/A').trim();
    if (!BPNR_CERT_SET.has(cert)) {
      issues.push({
        path: `${p}.taxCertificate`,
        code: 'INVALID_TAX_CERTIFICATE',
        severity: 'error',
        message: `TaxCertificate BPNR harus salah satu dari: ${BPNR_TAX_CERTIFICATES.join(', ')}.`,
      });
    }

    const receipt = slip.counterpartReceiptNumber?.trim() ?? '';
    if (cert === 'COD' && !receipt) {
      issues.push({
        path: `${p}.counterpartReceiptNumber`,
        code: 'MISSING_COD_RECEIPT_NUMBER',
        severity: 'error',
        message:
          'CounterpartReceiptNumber (Nomor Tanda Terima SKD/COD WPLN) wajib diisi apabila TaxCertificate adalah "COD".',
      });
    } else if (receipt && hasIllegalXmlChars(receipt)) {
      issues.push({
        path: `${p}.counterpartReceiptNumber`,
        code: 'ILLEGAL_XML_CHAR',
        severity: 'error',
        message: 'CounterpartReceiptNumber mengandung karakter kontrol XML tidak valid.',
      });
    }

    const cpName = (slip.counterpartName ?? '').trim();
    if (!cpName || hasIllegalXmlChars(cpName)) {
      issues.push({
        path: `${p}.counterpartName`,
        code: 'INVALID_COUNTERPART_NAME',
        severity: 'error',
        message: 'Nama penerima penghasilan luar negeri (CounterpartName) wajib diisi.',
      });
    }

    const cpCountry = (slip.counterpartCountry ?? '').trim();
    if (cpCountry === 'IDN') {
      issues.push({
        path: `${p}.counterpartCountry`,
        code: 'COUNTERPART_COUNTRY_IDN',
        severity: 'error',
        message: 'BPNR hanya untuk Wajib Pajak Luar Negeri; CounterpartCountry tidak boleh IDN.',
      });
    } else if (!COUNTRIES.has(cpCountry)) {
      issues.push({
        path: `${p}.counterpartCountry`,
        code: 'INVALID_COUNTERPART_COUNTRY',
        severity: 'error',
        message: `Kode negara lawan transaksi "${cpCountry}" tidak ditemukan di referensi DJP.`,
      });
    }

    const cpAddress = (slip.counterpartAddress ?? '').trim();
    if (!cpAddress || hasIllegalXmlChars(cpAddress)) {
      issues.push({
        path: `${p}.counterpartAddress`,
        code: 'INVALID_COUNTERPART_ADDRESS',
        severity: 'error',
        message: 'Alamat penerima penghasilan luar negeri (CounterpartAddress) wajib diisi.',
      });
    }

    const dob = slip.counterpartDob?.trim() ?? '';
    if (dob && !isValidIsoDate(dob)) {
      issues.push({
        path: `${p}.counterpartDob`,
        code: 'INVALID_COUNTERPART_DOB',
        severity: 'error',
        message: 'CounterpartDob harus berformat YYYY-MM-DD yang valid apabila diisi.',
      });
    }

    checkOptionalTextField(
      issues,
      `${p}.counterpartBirthCity`,
      slip.counterpartBirthCity,
      'CounterpartBirthCity',
    );
    checkOptionalTextField(
      issues,
      `${p}.counterpartPassport`,
      slip.counterpartPassport,
      'CounterpartPassport',
    );
    checkOptionalTextField(issues, `${p}.counterpartKitas`, slip.counterpartKitas, 'CounterpartKitas');

    const objCode = (slip.taxObjectCode ?? '').trim();
    if (!TAX_OBJECT_CODE_RE.test(objCode)) {
      issues.push({
        path: `${p}.taxObjectCode`,
        code: 'INVALID_TAX_OBJECT_CODE',
        severity: 'error',
        message: 'Kode Objek Pajak harus berformat NN-NNN-NN (contoh: 27-104-01).',
      });
    } else if (!BPNR_CODE_SET.has(objCode)) {
      issues.push({
        path: `${p}.taxObjectCode`,
        code: 'UNKNOWN_TAX_OBJECT_CODE',
        severity: 'warning',
        message: `Kode Objek Pajak "${objCode}" tidak termasuk kode resmi BPNR di katalog DJP.`,
      });
    }

    const grossRes = tryParseDecimalToCents(slip.grossIncome);
    if (!grossRes.ok) {
      issues.push({
        path: `${p}.grossIncome`,
        code: grossRes.code,
        severity: 'error',
        message: grossRes.message,
      });
    } else if (grossRes.cents <= 0n) {
      issues.push({
        path: `${p}.grossIncome`,
        code: 'NON_POSITIVE_GROSS_INCOME',
        severity: 'error',
        message: 'Penghasilan bruto (GrossIncome) harus lebih besar dari 0.',
      });
    }

    const deemedRes = tryParseDecimalToCents(slip.deemed ?? 100);
    if (!deemedRes.ok) {
      issues.push({
        path: `${p}.deemed`,
        code: deemedRes.code,
        severity: 'error',
        message: deemedRes.message,
      });
    } else if (deemedRes.cents > 10000n) {
      issues.push({
        path: `${p}.deemed`,
        code: 'DEEMED_OUT_OF_RANGE',
        severity: 'error',
        message: 'Persentase Deemed harus berada antara 0 dan 100.',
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
        message: `Jenis dokumen dasar "${docType}" tidak termasuk enum resmi DJP.`,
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
    } else if (sp2d && hasIllegalXmlChars(sp2d)) {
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
    } else if (Number.isInteger(slip.taxPeriodMonth) && Number.isInteger(slip.taxPeriodYear)) {
      const whDate = slip.withholdingDate.trim();
      const whYm = Number(whDate.slice(0, 4)) * 12 + Number(whDate.slice(5, 7));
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
  });

  return issues;
}

export function validateBpnrBatch(batch: BpnrBatch): ValidationResult {
  const issues = validateBpnr(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return { valid: errors.length === 0, errors, warnings };
}

export interface BpnrBuildOutput {
  xml: string;
  count: number;
  totalGrossIncome: string;
  totalWithheldPph26: string;
  warnings: ValidationIssue[];
}

function nullableTrimmed(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

export function buildBpnrBulkXml(batch: BpnrBatch): BpnrBuildOutput {
  const issues = validateBpnr(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  if (errors.length > 0) {
    throw new CoretaxValidationError(
      `Validasi e-Bupot Non-Residen (BPNR) gagal dengan ${errors.length} galat.`,
      issues,
    );
  }

  let totalGrossCents = 0n;
  let totalWithheldCents = 0n;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<BpnrBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    xmlTag('TIN', batch.tin.trim(), '\t'),
    '\t<ListOfBpnr>',
  ];

  for (const slip of batch.slips) {
    const grossRes = tryParseDecimalToCents(slip.grossIncome);
    const deemedRes = tryParseDecimalToCents(slip.deemed ?? 100);
    const rateRes = tryParseDecimalToCents(slip.rate);
    const grossCents = grossRes.ok ? grossRes.cents : 0n;
    const deemedCents = deemedRes.ok ? deemedRes.cents : 10000n;
    const rateCents = rateRes.ok ? rateRes.cents : 0n;
    const cert = (slip.taxCertificate ?? 'N/A').trim();

    totalGrossCents += grossCents;
    if (cert !== 'DTP') {
      totalWithheldCents += roundRatioToWholeRupiahCents(
        grossCents,
        deemedCents * rateCents,
        100_000_000n,
      );
    }

    const govOpt = (slip.govTreasurerOpt ?? 'N/A').trim();
    const receiptVal = cert === 'COD' ? nullableTrimmed(slip.counterpartReceiptNumber) : null;
    const sp2dVal = govOpt !== 'N/A' ? nullableTrimmed(slip.sp2dNumber) : null;

    lines.push('\t\t<Bpnr>');
    lines.push(xmlTag('TaxPeriodMonth', String(slip.taxPeriodMonth), '\t\t\t'));
    lines.push(xmlTag('TaxPeriodYear', String(slip.taxPeriodYear), '\t\t\t'));
    lines.push(xmlTag('CounterpartTin', slip.counterpartTin.trim(), '\t\t\t'));
    lines.push(xmlTag('CounterpartReceiptNumber', receiptVal, '\t\t\t', { nillable: true }));
    lines.push(xmlTag('CounterpartName', slip.counterpartName.trim(), '\t\t\t'));
    lines.push(xmlTag('CounterpartCountry', slip.counterpartCountry.trim(), '\t\t\t'));
    lines.push(xmlTag('CounterpartAddress', slip.counterpartAddress.trim(), '\t\t\t'));
    lines.push(
      xmlTag('CounterpartDob', nullableTrimmed(slip.counterpartDob), '\t\t\t', { nillable: true }),
    );
    lines.push(
      xmlTag('CounterpartBirthCity', nullableTrimmed(slip.counterpartBirthCity), '\t\t\t', {
        nillable: true,
      }),
    );
    lines.push(
      xmlTag('CounterpartPassport', nullableTrimmed(slip.counterpartPassport), '\t\t\t', {
        nillable: true,
      }),
    );
    lines.push(
      xmlTag('CounterpartKitas', nullableTrimmed(slip.counterpartKitas), '\t\t\t', {
        nillable: true,
      }),
    );
    lines.push(xmlTag('TaxCertificate', cert, '\t\t\t'));
    lines.push(xmlTag('TaxObjectCode', slip.taxObjectCode.trim(), '\t\t\t'));
    lines.push(xmlTag('GrossIncome', centsToXmlString(grossCents), '\t\t\t'));
    lines.push(xmlTag('Deemed', centsToXmlString(deemedCents), '\t\t\t'));
    lines.push(xmlTag('Rate', centsToXmlString(rateCents), '\t\t\t'));
    lines.push(xmlTag('Document', slip.document.trim(), '\t\t\t'));
    lines.push(xmlTag('DocumentNumber', slip.documentNumber.trim(), '\t\t\t'));
    lines.push(xmlTag('DocumentDate', slip.documentDate.trim(), '\t\t\t'));
    lines.push(xmlTag('GovTreasurerOpt', govOpt, '\t\t\t'));
    lines.push(xmlTag('SP2DNumber', sp2dVal, '\t\t\t', { nillable: true }));
    lines.push(xmlTag('WithholdingDate', slip.withholdingDate.trim(), '\t\t\t'));
    lines.push(xmlTag('IDPlaceOfBusinessActivity', slip.withholderIdTku.trim(), '\t\t\t'));
    lines.push('\t\t</Bpnr>');
  }

  lines.push('\t</ListOfBpnr>');
  lines.push('</BpnrBulk>');

  return {
    xml: lines.join('\n'),
    count: batch.slips.length,
    totalGrossIncome: centsToXmlString(totalGrossCents),
    totalWithheldPph26: centsToXmlString(totalWithheldCents),
    warnings,
  };
}

export function parseBpnrBulkXml(xml: string): BpnrBatch {
  const parsed = parseXmlSafe(xml);
  const root = parsed['BpnrBulk'] as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') {
    throw new Error('Root element <BpnrBulk> tidak ditemukan.');
  }
  const tin = xmlText(root['TIN']);
  const listContainer = root['ListOfBpnr'] as Record<string, unknown> | undefined;
  const rawSlips = asArray(
    listContainer?.['Bpnr'] as Record<string, unknown> | Record<string, unknown>[] | undefined,
  );

  const slips: BpnrEntry[] = rawSlips.map((b) => ({
    taxPeriodMonth: Number(xmlText(b['TaxPeriodMonth'])),
    taxPeriodYear: Number(xmlText(b['TaxPeriodYear'])),
    counterpartTin: xmlText(b['CounterpartTin']),
    counterpartReceiptNumber: xmlNullableText(b['CounterpartReceiptNumber']),
    counterpartName: xmlText(b['CounterpartName']),
    counterpartCountry: xmlText(b['CounterpartCountry']),
    counterpartAddress: xmlText(b['CounterpartAddress']),
    counterpartDob: xmlNullableText(b['CounterpartDob']),
    counterpartBirthCity: xmlNullableText(b['CounterpartBirthCity']),
    counterpartPassport: xmlNullableText(b['CounterpartPassport']),
    counterpartKitas: xmlNullableText(b['CounterpartKitas']),
    taxCertificate: (xmlText(b['TaxCertificate']) || 'N/A') as BpnrEntry['taxCertificate'],
    taxObjectCode: xmlText(b['TaxObjectCode']),
    grossIncome: xmlText(b['GrossIncome']),
    deemed: xmlText(b['Deemed']) || '100',
    rate: xmlText(b['Rate']),
    document: xmlText(b['Document']),
    documentNumber: xmlText(b['DocumentNumber']),
    documentDate: xmlText(b['DocumentDate']),
    govTreasurerOpt: (xmlText(b['GovTreasurerOpt']) || 'N/A') as BpnrEntry['govTreasurerOpt'],
    sp2dNumber: xmlNullableText(b['SP2DNumber']),
    withholdingDate: xmlText(b['WithholdingDate']),
    withholderIdTku: xmlText(b['IDPlaceOfBusinessActivity']),
  }));

  return { tin, slips };
}
