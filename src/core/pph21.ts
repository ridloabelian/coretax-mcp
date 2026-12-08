import { BPU_DOCUMENTS, BPMP_TAX_CERTIFICATES, TAX_OBJECT_CODE_SET } from '../data/tax-codes.js';
import {
  PASAL_17_BRACKETS,
  PTKP_TABLE,
  TER_DAILY_BRACKETS,
  TER_TABLES,
  type PtkpCode,
  type TerCategory,
} from '../data/ter-rates.js';
import { isValidIsoDate, validateNitku22, validateNpwp16 } from './identifiers.js';
import {
  CoretaxValidationError,
  type Bp21Batch,
  type Bp21Entry,
  type BpmpBatch,
  type BpmpEntry,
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

const BPMP_CERT_SET = new Set<string>(BPMP_TAX_CERTIFICATES);
const BP21_CERT_SET = new Set<string>(['N/A', 'DTP', 'ETC', 'SKB', 'SKD', 'TaxExAr21', 'COD']);
const BPU_DOC_SET = new Set<string>(BPU_DOCUMENTS);
const TAX_OBJECT_CODE_RE = /^\d{2}-\d{3}-\d{2}$/;

function assertNonNegInt(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    throw new Error(`${name} harus berupa bilangan bulat non-negatif (IDR).`);
  }
  return value;
}

export function resolvePtkp(status: string): (typeof PTKP_TABLE)[PtkpCode] {
  const norm = status.trim().toUpperCase().replace(/\s+/g, '') as PtkpCode;
  const entry = PTKP_TABLE[norm];
  if (!entry) {
    throw new Error(
      `Status PTKP "${status}" tidak valid. Pilih salah satu: ${Object.keys(PTKP_TABLE).join(', ')}.`,
    );
  }
  return entry;
}

export function lookupTerRateBps(category: TerCategory, grossRupiah: number): number {
  assertNonNegInt(grossRupiah, 'grossRupiah');
  const brackets = TER_TABLES[category];
  for (const br of brackets) {
    if (grossRupiah >= br.minGross && (br.maxGross === null || grossRupiah <= br.maxGross)) {
      return br.rateBps;
    }
  }
  return brackets[brackets.length - 1]!.rateBps;
}

export interface Pph21TerMonthlyInput {
  grossMonthly: number;
  ptkpStatus: string;
  thrOrBonus?: number;
  grossUp?: boolean;
}

export interface Pph21TerMonthlyResult {
  scheme: 'ter_monthly';
  ptkpStatus: PtkpCode;
  terCategory: TerCategory;
  baseGross: number;
  thrOrBonus: number;
  totalGross: number;
  rateBps: number;
  ratePercent: number;
  pph21: number;
  takeHomePay: number;
  grossUpApplied: boolean;
}

export function calculatePph21TerMonthly(input: Pph21TerMonthlyInput): Pph21TerMonthlyResult {
  const base = assertNonNegInt(input.grossMonthly, 'grossMonthly');
  const thr = assertNonNegInt(input.thrOrBonus ?? 0, 'thrOrBonus');
  const targetGross = base + thr;
  const ptkp = resolvePtkp(input.ptkpStatus);

  if (!input.grossUp) {
    const bps = lookupTerRateBps(ptkp.terCategory, targetGross);
    const pph21 = Number((BigInt(targetGross) * BigInt(bps)) / 10000n);
    return {
      scheme: 'ter_monthly',
      ptkpStatus: ptkp.code,
      terCategory: ptkp.terCategory,
      baseGross: base,
      thrOrBonus: thr,
      totalGross: targetGross,
      rateBps: bps,
      ratePercent: bps / 100,
      pph21,
      takeHomePay: targetGross - pph21,
      grossUpApplied: false,
    };
  }

  // Exact closed-form bracket evaluation so net after TER tax >= targetGross
  const targetBig = BigInt(targetGross);
  const brackets = TER_TABLES[ptkp.terCategory];
  let bestGross: bigint | null = null;
  let bestBps = 0;
  let bestTax = 0n;

  for (const br of brackets) {
    const rateBig = BigInt(br.rateBps);
    const denom = 10000n - rateBig;
    const minGrossBig = BigInt(br.minGross);
    let g = (targetBig * 10000n + denom - 1n) / denom;
    if (g < minGrossBig) {
      g = minGrossBig;
    }
    while (
      g - 1n >= minGrossBig &&
      (g - 1n) - ((g - 1n) * rateBig) / 10000n >= targetBig
    ) {
      g -= 1n;
    }
    if (br.maxGross !== null && g > BigInt(br.maxGross)) {
      continue;
    }
    const tax = (g * rateBig) / 10000n;
    const net = g - tax;
    if (net >= targetBig && (bestGross === null || g < bestGross)) {
      bestGross = g;
      bestBps = br.rateBps;
      bestTax = tax;
    }
  }

  if (bestGross === null) {
    throw new Error('Gagal menghitung gross-up TER bulanan pada seluruh lapis tarif.');
  }

  const grossUp = Number(bestGross);
  const tax = Number(bestTax);

  return {
    scheme: 'ter_monthly',
    ptkpStatus: ptkp.code,
    terCategory: ptkp.terCategory,
    baseGross: base,
    thrOrBonus: thr,
    totalGross: grossUp,
    rateBps: bestBps,
    ratePercent: bestBps / 100,
    pph21: tax,
    takeHomePay: grossUp - tax,
    grossUpApplied: true,
  };
}

export interface Pasal17BreakdownLayer {
  layer: number;
  ratePercent: number;
  taxableInLayer: number;
  taxInLayer: number;
}

export function applyPasal17Brackets(pkpRupiah: number): {
  totalTax: number;
  breakdown: Pasal17BreakdownLayer[];
} {
  assertNonNegInt(pkpRupiah, 'pkpRupiah');
  let remaining = BigInt(pkpRupiah);
  let prevCap = 0n;
  let totalTaxCents = 0n;
  const breakdown: Pasal17BreakdownLayer[] = [];

  for (const br of PASAL_17_BRACKETS) {
    if (remaining <= 0n) break;
    const width = br.maxPkp === null ? remaining : BigInt(br.maxPkp) - prevCap;
    const slice = remaining < width ? remaining : width;
    const sliceTax = (slice * BigInt(br.ratePercent)) / 100n;
    totalTaxCents += slice * BigInt(br.ratePercent);
    breakdown.push({
      layer: br.layer,
      ratePercent: br.ratePercent,
      taxableInLayer: Number(slice),
      taxInLayer: Number(sliceTax),
    });
    remaining -= slice;
    if (br.maxPkp !== null) {
      prevCap = BigInt(br.maxPkp);
    }
  }

  return {
    totalTax: Number(totalTaxCents / 100n),
    breakdown,
  };
}

export interface Pph21DecemberInput {
  annualGross: number;
  ptkpStatus: string;
  withheldJanNov: number;
  pensionAnnual?: number;
  zakatAnnual?: number;
  monthsWorked?: number;
}

export interface Pph21DecemberResult {
  scheme: 'december_reconciliation';
  ptkpStatus: PtkpCode;
  ptkpAnnual: number;
  annualGross: number;
  biayaJabatan: number;
  pensionAnnual: number;
  zakatAnnual: number;
  annualNeto: number;
  pkpAnnual: number;
  annualPph21: number;
  withheldJanNov: number;
  pph21December: number;
  status: 'kurang_bayar' | 'lebih_bayar' | 'nihil';
  breakdown: Pasal17BreakdownLayer[];
}

export function calculatePph21DecemberReconciliation(
  input: Pph21DecemberInput,
): Pph21DecemberResult {
  const annualGross = assertNonNegInt(input.annualGross, 'annualGross');
  const withheldJanNov = assertNonNegInt(input.withheldJanNov, 'withheldJanNov');
  const pensionAnnual = assertNonNegInt(input.pensionAnnual ?? 0, 'pensionAnnual');
  const zakatAnnual = assertNonNegInt(input.zakatAnnual ?? 0, 'zakatAnnual');
  const monthsWorked = input.monthsWorked ?? 12;
  if (!Number.isInteger(monthsWorked) || monthsWorked < 1 || monthsWorked > 12) {
    throw new Error('monthsWorked harus bilangan bulat 1 s.d. 12.');
  }

  const ptkp = resolvePtkp(input.ptkpStatus);
  const biayaJabatanCap = 500_000 * monthsWorked;
  const biayaJabatanRaw = Math.floor((annualGross * 5) / 100);
  const biayaJabatan = Math.min(biayaJabatanRaw, biayaJabatanCap);

  const annualNeto = Math.max(0, annualGross - biayaJabatan - pensionAnnual - zakatAnnual);
  const pkpRaw = Math.max(0, annualNeto - ptkp.annualAmount);
  const pkpAnnual = Math.floor(pkpRaw / 1000) * 1000;

  const { totalTax: annualPph21, breakdown } = applyPasal17Brackets(pkpAnnual);
  const pph21December = annualPph21 - withheldJanNov;
  const status =
    pph21December > 0 ? 'kurang_bayar' : pph21December < 0 ? 'lebih_bayar' : 'nihil';

  return {
    scheme: 'december_reconciliation',
    ptkpStatus: ptkp.code,
    ptkpAnnual: ptkp.annualAmount,
    annualGross,
    biayaJabatan,
    pensionAnnual,
    zakatAnnual,
    annualNeto,
    pkpAnnual,
    annualPph21,
    withheldJanNov,
    pph21December,
    status,
    breakdown,
  };
}

export interface Pph21NonEmployeeResult {
  scheme: 'non_employee';
  gross: number;
  deemedPercent: 50;
  dpp: number;
  pph21: number;
  effectiveRatePercent: number;
  breakdown: Pasal17BreakdownLayer[];
}

export function calculatePph21NonEmployee(gross: number): Pph21NonEmployeeResult {
  const grossInt = assertNonNegInt(gross, 'gross');
  const dpp = Math.floor(grossInt / 2);
  const { totalTax: pph21, breakdown } = applyPasal17Brackets(dpp);
  return {
    scheme: 'non_employee',
    gross: grossInt,
    deemedPercent: 50,
    dpp,
    pph21,
    effectiveRatePercent: grossInt > 0 ? Number(((pph21 / grossInt) * 100).toFixed(4)) : 0,
    breakdown,
  };
}

export interface Pph21DailyResult {
  scheme: 'daily';
  gross: number;
  days: number;
  averageDailyGross: number;
  ratePercent: number | null;
  pph21: number;
  note: string;
}

export function calculatePph21Daily(gross: number, days: number): Pph21DailyResult {
  const grossInt = assertNonNegInt(gross, 'gross');
  if (!Number.isInteger(days) || days < 1) {
    throw new Error('days harus bilangan bulat >= 1.');
  }
  const bigGross = BigInt(grossInt);
  const bigDays = BigInt(days);
  const averageDailyGross = Math.floor(grossInt / days);

  if (bigGross <= 450_000n * bigDays) {
    return {
      scheme: 'daily',
      gross: grossInt,
      days,
      averageDailyGross,
      ratePercent: TER_DAILY_BRACKETS[0]!.rateBps / 100,
      pph21: 0,
      note: 'TER Harian 0% (rata-rata penghasilan bruto harian <= Rp450.000, PP 58/2023 Lampiran D).',
    };
  }
  if (bigGross <= 2_500_000n * bigDays) {
    const bps = TER_DAILY_BRACKETS[1]!.rateBps;
    const pph21 = Number((bigGross * BigInt(bps)) / 10000n);
    return {
      scheme: 'daily',
      gross: grossInt,
      days,
      averageDailyGross,
      ratePercent: bps / 100,
      pph21,
      note: 'TER Harian 0,5% (rata-rata penghasilan bruto harian > Rp450.000 s.d. Rp2.500.000, PP 58/2023 Lampiran D).',
    };
  }

  // > Rp2.500.000/day -> 50% bruto x Pasal 17 brackets scaled by paid days
  let remaining = bigGross;
  let taxScaled = 0n;
  let prevCap = 0n;
  for (const br of PASAL_17_BRACKETS) {
    if (remaining <= 0n) break;
    const width =
      br.maxPkp === null ? remaining : (BigInt(br.maxPkp) - prevCap) * bigDays * 2n;
    const slice = remaining < width ? remaining : width;
    taxScaled += slice * BigInt(br.ratePercent);
    remaining -= slice;
    if (br.maxPkp !== null) {
      prevCap = BigInt(br.maxPkp);
    }
  }
  const pph21 = Number(taxScaled / 200n);
  return {
    scheme: 'daily',
    gross: grossInt,
    days,
    averageDailyGross,
    ratePercent: null,
    pph21,
    note: 'Rata-rata bruto harian > Rp2.500.000: memakai Pasal 17 UU HPP x 50% penghasilan bruto.',
  };
}

export function validateBpmp(batch: BpmpBatch): ValidationIssue[] {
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
      message: 'Batch BPMP harus berisi minimal satu bukti potong bulanan.',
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
        message: 'Masa pajak harus bilangan bulat 1 s.d. 12.',
      });
    } else if (slip.taxPeriodMonth === 12) {
      issues.push({
        path: `${p}.taxPeriodMonth`,
        code: 'DECEMBER_USES_BPA1',
        severity: 'warning',
        message: 'Masa Pajak Desember untuk pegawai tetap menggunakan BPA1 (Pasal 17 setahun), bukan BPMP TER.',
      });
    }

    if (!Number.isInteger(slip.taxPeriodYear) || slip.taxPeriodYear < 2024 || slip.taxPeriodYear > 2100) {
      issues.push({
        path: `${p}.taxPeriodYear`,
        code: 'INVALID_PERIOD_YEAR',
        severity: 'error',
        message: 'Tahun pajak harus 2024 s.d. 2100.',
      });
    }

    const opt = (slip.counterpartOpt ?? 'Resident').trim();
    if (opt !== 'Resident' && opt !== 'Foreign') {
      issues.push({
        path: `${p}.counterpartOpt`,
        code: 'INVALID_COUNTERPART_OPT',
        severity: 'error',
        message: 'CounterpartOpt harus "Resident" atau "Foreign".',
      });
    }
    if (opt === 'Foreign' && (!slip.counterpartPassport || !slip.counterpartPassport.trim())) {
      issues.push({
        path: `${p}.counterpartPassport`,
        code: 'MISSING_PASSPORT',
        severity: 'error',
        message: 'CounterpartPassport wajib diisi untuk pegawai Foreign.',
      });
    }

    const cpTin = validateNpwp16(slip.counterpartTin ?? '');
    if (!cpTin.valid || cpTin.isZeroPlaceholder) {
      issues.push({
        path: `${p}.counterpartTin`,
        code: 'INVALID_COUNTERPART_TIN',
        severity: 'error',
        message: cpTin.reason ?? 'NIK/NPWP pegawai harus 16 digit valid.',
      });
    }

    let ptkpInfo: ReturnType<typeof resolvePtkp> | null = null;
    try {
      ptkpInfo = resolvePtkp(slip.ptkpStatus ?? '');
    } catch (e) {
      issues.push({
        path: `${p}.ptkpStatus`,
        code: 'INVALID_PTKP',
        severity: 'error',
        message: (e as Error).message,
      });
    }

    if (!slip.position || !slip.position.trim() || hasIllegalXmlChars(slip.position)) {
      issues.push({
        path: `${p}.position`,
        code: 'INVALID_POSITION',
        severity: 'error',
        message: 'Jabatan/posisi pegawai wajib diisi.',
      });
    }

    const cert = (slip.taxCertificate ?? 'N/A').trim();
    if (!BPMP_CERT_SET.has(cert)) {
      issues.push({
        path: `${p}.taxCertificate`,
        code: 'INVALID_TAX_CERTIFICATE',
        severity: 'error',
        message: `TaxCertificate BPMP harus salah satu dari: ${BPMP_TAX_CERTIFICATES.join(', ')}.`,
      });
    }

    const objCode = (slip.taxObjectCode ?? '21-100-01').trim();
    if (!TAX_OBJECT_CODE_RE.test(objCode)) {
      issues.push({
        path: `${p}.taxObjectCode`,
        code: 'INVALID_TAX_OBJECT_CODE',
        severity: 'error',
        message: 'Kode Objek Pajak harus berformat NN-NNN-NN (contoh: 21-100-01).',
      });
    } else if (!TAX_OBJECT_CODE_SET.has(objCode)) {
      issues.push({
        path: `${p}.taxObjectCode`,
        code: 'UNKNOWN_TAX_OBJECT_CODE',
        severity: 'warning',
        message: `Kode Objek Pajak "${objCode}" tidak ada di katalog bawaan.`,
      });
    }

    const grossRes = tryParseDecimalToCents(slip.gross);
    if (!grossRes.ok) {
      issues.push({
        path: `${p}.gross`,
        code: grossRes.code,
        severity: 'error',
        message: grossRes.message,
      });
    }

    const autoTer = batch.autoCalculateTer !== false;
    if (slip.rate === undefined && !autoTer) {
      issues.push({
        path: `${p}.rate`,
        code: 'MISSING_RATE',
        severity: 'error',
        message: 'Rate wajib diisi bila autoCalculateTer=false.',
      });
    } else if (slip.rate !== undefined) {
      const rateRes = tryParseDecimalToCents(slip.rate);
      if (!rateRes.ok) {
        issues.push({ path: `${p}.rate`, code: rateRes.code, severity: 'error', message: rateRes.message });
      } else if (rateRes.cents > 10000n) {
        issues.push({ path: `${p}.rate`, code: 'RATE_OUT_OF_RANGE', severity: 'error', message: 'Tarif harus 0..100%.' });
      } else if (ptkpInfo && grossRes.ok) {
        const expectedBps = lookupTerRateBps(ptkpInfo.terCategory, Number(grossRes.cents / 100n));
        if (BigInt(expectedBps) !== rateRes.cents) {
          issues.push({
            path: `${p}.rate`,
            code: 'TER_RATE_MISMATCH',
            severity: 'warning',
            message: `Tarif diisi ${centsToXmlString(rateRes.cents)}% berbeda dari tabel TER PP 58/2023 (${(expectedBps / 100).toString()}%).`,
          });
        }
      }
    }

    const tkuCheck = validateNitku22(
      slip.idTku ?? '',
      tinCheck.valid ? tinCheck.normalized : undefined,
    );
    if (!tkuCheck.valid) {
      issues.push({
        path: `${p}.idTku`,
        code: 'INVALID_IDTKU',
        severity: 'error',
        message: tkuCheck.reason ?? 'ID TKU pemotong harus 22 digit.',
      });
    }

    if (!isValidIsoDate(slip.withholdingDate ?? '')) {
      issues.push({
        path: `${p}.withholdingDate`,
        code: 'INVALID_WITHHOLDING_DATE',
        severity: 'error',
        message: 'WithholdingDate harus berformat YYYY-MM-DD yang valid.',
      });
    } else if (Number.isInteger(slip.taxPeriodMonth) && Number.isInteger(slip.taxPeriodYear)) {
      const whYm = Number(slip.withholdingDate.slice(0, 4)) * 12 + Number(slip.withholdingDate.slice(5, 7));
      const pYm = slip.taxPeriodYear * 12 + slip.taxPeriodMonth;
      if (whYm < pYm) {
        issues.push({
          path: `${p}.withholdingDate`,
          code: 'WITHHOLDING_BEFORE_PERIOD',
          severity: 'error',
          message: 'WithholdingDate tidak boleh sebelum masa pajak.',
        });
      }
    }
  });

  return issues;
}

export function validateBpmpBatch(batch: BpmpBatch): ValidationResult {
  const issues = validateBpmp(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return { valid: errors.length === 0, errors, warnings };
}

export interface BpmpBuildOutput {
  xml: string;
  count: number;
  totalGross: string;
  totalPph21: string;
  warnings: ValidationIssue[];
}

export function buildBpmpXml(batch: BpmpBatch): BpmpBuildOutput {
  const issues = validateBpmp(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  if (errors.length > 0) {
    throw new CoretaxValidationError(
      `Validasi BPMP PPh 21 Bulanan gagal dengan ${errors.length} galat.`,
      issues,
    );
  }

  let totalGrossCents = 0n;
  let totalTaxCents = 0n;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<MmPayrollBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    xmlTag('TIN', batch.tin.trim(), '\t'),
    '\t<ListOfMmPayroll>',
  ];

  for (const slip of batch.slips) {
    const ptkp = resolvePtkp(slip.ptkpStatus);
    const grossRes = tryParseDecimalToCents(slip.gross);
    const grossCents = grossRes.ok ? grossRes.cents : 0n;
    const rateCents =
      slip.rate !== undefined
        ? (tryParseDecimalToCents(slip.rate) as { ok: true; cents: bigint }).cents
        : BigInt(lookupTerRateBps(ptkp.terCategory, Number(grossCents / 100n)));

    totalGrossCents += grossCents;
    // Floor to integer IDR per PP 58/2023
    const taxCents = ((grossCents * rateCents) / 10000n / 100n) * 100n;
    totalTaxCents += taxCents;

    const passport =
      slip.counterpartPassport && slip.counterpartPassport.trim() !== ''
        ? slip.counterpartPassport.trim()
        : null;

    lines.push('\t\t<MmPayroll>');
    lines.push(xmlTag('TaxPeriodMonth', String(slip.taxPeriodMonth), '\t\t\t'));
    lines.push(xmlTag('TaxPeriodYear', String(slip.taxPeriodYear), '\t\t\t'));
    lines.push(xmlTag('CounterpartOpt', (slip.counterpartOpt ?? 'Resident').trim(), '\t\t\t'));
    lines.push(xmlTag('CounterpartPassport', passport, '\t\t\t', { nillable: true }));
    lines.push(xmlTag('CounterpartTin', slip.counterpartTin.trim(), '\t\t\t'));
    lines.push(xmlTag('StatusTaxExemption', ptkp.code, '\t\t\t'));
    lines.push(xmlTag('Position', slip.position.trim(), '\t\t\t'));
    lines.push(xmlTag('TaxCertificate', (slip.taxCertificate ?? 'N/A').trim(), '\t\t\t'));
    lines.push(xmlTag('TaxObjectCode', (slip.taxObjectCode ?? '21-100-01').trim(), '\t\t\t'));
    lines.push(xmlTag('Gross', centsToXmlString(grossCents), '\t\t\t'));
    lines.push(xmlTag('Rate', centsToXmlString(rateCents), '\t\t\t'));
    lines.push(xmlTag('IDPlaceOfBusinessActivity', slip.idTku.trim(), '\t\t\t'));
    lines.push(xmlTag('WithholdingDate', slip.withholdingDate.trim(), '\t\t\t'));
    lines.push('\t\t</MmPayroll>');
  }

  lines.push('\t</ListOfMmPayroll>');
  lines.push('</MmPayrollBulk>');

  return {
    xml: lines.join('\n'),
    count: batch.slips.length,
    totalGross: centsToXmlString(totalGrossCents),
    totalPph21: centsToXmlString(totalTaxCents),
    warnings,
  };
}

export function parseBpmpXml(xml: string): BpmpBatch {
  const parsed = parseXmlSafe(xml);
  const root = parsed['MmPayrollBulk'] as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') {
    throw new Error('Root element <MmPayrollBulk> tidak ditemukan.');
  }
  const tin = xmlText(root['TIN']);
  const listContainer = root['ListOfMmPayroll'] as Record<string, unknown> | undefined;
  const rawList = asArray(
    listContainer?.['MmPayroll'] as Record<string, unknown> | Record<string, unknown>[] | undefined,
  );

  const slips: BpmpEntry[] = rawList.map((m) => ({
    taxPeriodMonth: Number(xmlText(m['TaxPeriodMonth'])),
    taxPeriodYear: Number(xmlText(m['TaxPeriodYear'])),
    counterpartOpt: (xmlText(m['CounterpartOpt']) || 'Resident') as 'Resident' | 'Foreign',
    counterpartPassport: xmlNullableText(m['CounterpartPassport']),
    counterpartTin: xmlText(m['CounterpartTin']),
    ptkpStatus: xmlText(m['StatusTaxExemption']),
    position: xmlText(m['Position']),
    taxCertificate: xmlText(m['TaxCertificate']) || 'N/A',
    taxObjectCode: xmlText(m['TaxObjectCode']) || '21-100-01',
    gross: xmlText(m['Gross']),
    rate: xmlText(m['Rate']),
    idTku: xmlText(m['IDPlaceOfBusinessActivity']),
    withholdingDate: xmlText(m['WithholdingDate']),
  }));

  return { tin, autoCalculateTer: false, slips };
}

export function validateBp21(batch: Bp21Batch): ValidationIssue[] {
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
      message: 'Batch BP21 harus berisi minimal satu bukti potong.',
    });
    return issues;
  }

  batch.slips.forEach((slip, idx) => {
    const p = `slips[${idx}]`;
    if (!Number.isInteger(slip.taxPeriodMonth) || slip.taxPeriodMonth < 1 || slip.taxPeriodMonth > 12) {
      issues.push({ path: `${p}.taxPeriodMonth`, code: 'INVALID_PERIOD_MONTH', severity: 'error', message: 'Masa pajak harus 1..12.' });
    }
    if (!Number.isInteger(slip.taxPeriodYear) || slip.taxPeriodYear < 2024 || slip.taxPeriodYear > 2100) {
      issues.push({ path: `${p}.taxPeriodYear`, code: 'INVALID_PERIOD_YEAR', severity: 'error', message: 'Tahun pajak harus 2024..2100.' });
    }

    const cpTin = validateNpwp16(slip.counterpartTin ?? '');
    if (!cpTin.valid || cpTin.isZeroPlaceholder) {
      issues.push({ path: `${p}.counterpartTin`, code: 'INVALID_COUNTERPART_TIN', severity: 'error', message: cpTin.reason ?? 'NPWP/NIK penerima harus 16 digit.' });
    }

    const recTku = validateNitku22(slip.recipientIdTku ?? '', cpTin.valid ? cpTin.normalized : undefined);
    if (!recTku.valid) {
      issues.push({ path: `${p}.recipientIdTku`, code: 'INVALID_RECIPIENT_IDTKU', severity: 'error', message: recTku.reason ?? 'ID TKU penerima harus 22 digit.' });
    }

    try {
      resolvePtkp(slip.ptkpStatus ?? '');
    } catch (e) {
      issues.push({ path: `${p}.ptkpStatus`, code: 'INVALID_PTKP', severity: 'error', message: (e as Error).message });
    }

    const cert = (slip.taxCertificate ?? 'N/A').trim();
    if (!BP21_CERT_SET.has(cert)) {
      issues.push({ path: `${p}.taxCertificate`, code: 'INVALID_TAX_CERTIFICATE', severity: 'error', message: `TaxCertificate "${cert}" tidak valid untuk BP21.` });
    }

    const objCode = (slip.taxObjectCode ?? '').trim();
    if (!TAX_OBJECT_CODE_RE.test(objCode)) {
      issues.push({ path: `${p}.taxObjectCode`, code: 'INVALID_TAX_OBJECT_CODE', severity: 'error', message: 'Kode Objek Pajak harus NN-NNN-NN (contoh: 21-100-07).' });
    } else if (!TAX_OBJECT_CODE_SET.has(objCode)) {
      issues.push({
        path: `${p}.taxObjectCode`,
        code: 'UNKNOWN_TAX_OBJECT_CODE',
        severity: 'warning',
        message: `Kode Objek Pajak "${objCode}" tidak ada di katalog bawaan.`,
      });
    }

    const grossRes = tryParseDecimalToCents(slip.gross);
    if (!grossRes.ok || grossRes.cents <= 0n) {
      issues.push({ path: `${p}.gross`, code: grossRes.ok ? 'NON_POSITIVE_GROSS' : grossRes.code, severity: 'error', message: grossRes.ok ? 'Penghasilan bruto harus > 0.' : grossRes.message });
    }

    const deemedRes = tryParseDecimalToCents(slip.deemed ?? 50);
    if (!deemedRes.ok || deemedRes.cents > 10000n) {
      issues.push({ path: `${p}.deemed`, code: deemedRes.ok ? 'DEEMED_OUT_OF_RANGE' : deemedRes.code, severity: 'error', message: deemedRes.ok ? 'Deemed (DPP %) harus 0..100.' : deemedRes.message });
    }

    const rateRes = tryParseDecimalToCents(slip.rate);
    if (!rateRes.ok || rateRes.cents > 10000n) {
      issues.push({ path: `${p}.rate`, code: rateRes.ok ? 'RATE_OUT_OF_RANGE' : rateRes.code, severity: 'error', message: rateRes.ok ? 'Tarif harus 0..100%.' : rateRes.message });
    }

    if (!BPU_DOC_SET.has((slip.document ?? '').trim())) {
      issues.push({ path: `${p}.document`, code: 'INVALID_DOCUMENT_TYPE', severity: 'error', message: `Document "${slip.document}" tidak termasuk enum resmi DJP.` });
    }
    if (!slip.documentNumber?.trim() || hasIllegalXmlChars(slip.documentNumber)) {
      issues.push({ path: `${p}.documentNumber`, code: 'INVALID_DOCUMENT_NUMBER', severity: 'error', message: 'Nomor dokumen wajib diisi.' });
    }
    if (!isValidIsoDate(slip.documentDate ?? '')) {
      issues.push({ path: `${p}.documentDate`, code: 'INVALID_DOCUMENT_DATE', severity: 'error', message: 'DocumentDate harus YYYY-MM-DD.' });
    }

    const whTku = validateNitku22(slip.withholderIdTku ?? '', tinCheck.valid ? tinCheck.normalized : undefined);
    if (!whTku.valid) {
      issues.push({ path: `${p}.withholderIdTku`, code: 'INVALID_WITHHOLDER_IDTKU', severity: 'error', message: whTku.reason ?? 'ID TKU pemotong harus 22 digit.' });
    }
    if (!isValidIsoDate(slip.withholdingDate ?? '')) {
      issues.push({ path: `${p}.withholdingDate`, code: 'INVALID_WITHHOLDING_DATE', severity: 'error', message: 'WithholdingDate harus YYYY-MM-DD.' });
    } else if (Number.isInteger(slip.taxPeriodMonth) && Number.isInteger(slip.taxPeriodYear)) {
      const whDate = slip.withholdingDate.trim();
      const whYm = Number(whDate.slice(0, 4)) * 12 + Number(whDate.slice(5, 7));
      const pYm = slip.taxPeriodYear * 12 + slip.taxPeriodMonth;
      if (whYm < pYm) {
        issues.push({
          path: `${p}.withholdingDate`,
          code: 'WITHHOLDING_BEFORE_PERIOD',
          severity: 'error',
          message: 'WithholdingDate tidak boleh sebelum masa pajak.',
        });
      }
    }
  });

  return issues;
}

export function validateBp21Batch(batch: Bp21Batch): ValidationResult {
  const issues = validateBp21(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return { valid: errors.length === 0, errors, warnings };
}

export interface Bp21BuildOutput {
  xml: string;
  count: number;
  totalGross: string;
  totalPph21: string;
  warnings: ValidationIssue[];
}

export function buildBp21Xml(batch: Bp21Batch): Bp21BuildOutput {
  const issues = validateBp21(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  if (errors.length > 0) {
    throw new CoretaxValidationError(
      `Validasi BP21 gagal dengan ${errors.length} galat.`,
      issues,
    );
  }

  let totalGrossCents = 0n;
  let totalTaxCents = 0n;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Bp21Bulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    xmlTag('TIN', batch.tin.trim(), '\t'),
    '\t<ListOfBp21>',
  ];

  for (const slip of batch.slips) {
    const grossCents = (tryParseDecimalToCents(slip.gross) as { ok: true; cents: bigint }).cents;
    const deemedCents = (tryParseDecimalToCents(slip.deemed ?? 50) as { ok: true; cents: bigint }).cents;
    const rateCents = (tryParseDecimalToCents(slip.rate) as { ok: true; cents: bigint }).cents;
    const ptkp = resolvePtkp(slip.ptkpStatus);

    totalGrossCents += grossCents;
    const dppCents = roundRatioToWholeRupiahCents(grossCents, deemedCents, 10000n);
    totalTaxCents += ((dppCents * rateCents) / 10000n / 100n) * 100n;

    lines.push('\t\t<Bp21>');
    lines.push(xmlTag('TaxPeriodMonth', String(slip.taxPeriodMonth), '\t\t\t'));
    lines.push(xmlTag('TaxPeriodYear', String(slip.taxPeriodYear), '\t\t\t'));
    lines.push(xmlTag('CounterpartTin', slip.counterpartTin.trim(), '\t\t\t'));
    lines.push(xmlTag('IDPlaceOfBusinessActivityOfIncomeRecipient', slip.recipientIdTku.trim(), '\t\t\t'));
    lines.push(xmlTag('StatusTaxExemption', ptkp.code, '\t\t\t'));
    lines.push(xmlTag('TaxCertificate', (slip.taxCertificate ?? 'N/A').trim(), '\t\t\t'));
    lines.push(xmlTag('TaxObjectCode', slip.taxObjectCode.trim(), '\t\t\t'));
    lines.push(xmlTag('Gross', centsToXmlString(grossCents), '\t\t\t'));
    lines.push(xmlTag('Deemed', centsToXmlString(deemedCents), '\t\t\t'));
    lines.push(xmlTag('Rate', centsToXmlString(rateCents), '\t\t\t'));
    lines.push(xmlTag('Document', slip.document.trim(), '\t\t\t'));
    lines.push(xmlTag('DocumentNumber', slip.documentNumber.trim(), '\t\t\t'));
    lines.push(xmlTag('DocumentDate', slip.documentDate.trim(), '\t\t\t'));
    lines.push(xmlTag('IDPlaceOfBusinessActivity', slip.withholderIdTku.trim(), '\t\t\t'));
    lines.push(xmlTag('WithholdingDate', slip.withholdingDate.trim(), '\t\t\t'));
    lines.push('\t\t</Bp21>');
  }

  lines.push('\t</ListOfBp21>');
  lines.push('</Bp21Bulk>');

  return {
    xml: lines.join('\n'),
    count: batch.slips.length,
    totalGross: centsToXmlString(totalGrossCents),
    totalPph21: centsToXmlString(totalTaxCents),
    warnings,
  };
}

export function parseBp21Xml(xml: string): Bp21Batch {
  const parsed = parseXmlSafe(xml);
  const root = parsed['Bp21Bulk'] as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') {
    throw new Error('Root element <Bp21Bulk> tidak ditemukan.');
  }
  const tin = xmlText(root['TIN']);
  const listContainer = root['ListOfBp21'] as Record<string, unknown> | undefined;
  const rawList = asArray(
    listContainer?.['Bp21'] as Record<string, unknown> | Record<string, unknown>[] | undefined,
  );

  const slips: Bp21Entry[] = rawList.map((b) => ({
    taxPeriodMonth: Number(xmlText(b['TaxPeriodMonth'])),
    taxPeriodYear: Number(xmlText(b['TaxPeriodYear'])),
    counterpartTin: xmlText(b['CounterpartTin']),
    recipientIdTku: xmlText(b['IDPlaceOfBusinessActivityOfIncomeRecipient']),
    ptkpStatus: xmlText(b['StatusTaxExemption']),
    taxCertificate: xmlText(b['TaxCertificate']) || 'N/A',
    taxObjectCode: xmlText(b['TaxObjectCode']),
    gross: xmlText(b['Gross']),
    deemed: xmlText(b['Deemed']) || '50',
    rate: xmlText(b['Rate']),
    document: xmlText(b['Document']),
    documentNumber: xmlText(b['DocumentNumber']),
    documentDate: xmlText(b['DocumentDate']),
    withholderIdTku: xmlText(b['IDPlaceOfBusinessActivity']),
    withholdingDate: xmlText(b['WithholdingDate']),
  }));

  return { tin, slips };
}
