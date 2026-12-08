import { BPMP_TAX_CERTIFICATES, TAX_OBJECT_CODE_SET } from '../data/tax-codes.js';
import { isValidIsoDate, validateNitku22, validateNpwp16 } from './identifiers.js';
import {
  calculatePph21DecemberReconciliation,
  resolvePtkp,
  type Pph21DecemberResult,
} from './pph21.js';
import {
  CoretaxValidationError,
  type Bpa1Batch,
  type Bpa1Entry,
  type DecimalInput,
  type ValidationIssue,
  type ValidationResult,
} from './types.js';
import {
  asArray,
  centsToXmlString,
  hasIllegalXmlChars,
  parseXmlSafe,
  tryParseDecimalToCents,
  xmlNullableText,
  xmlTag,
  xmlText,
} from './xml-utils.js';

const BPA1_CERT_SET = new Set<string>(BPMP_TAX_CERTIFICATES);
const YES_NO_SET = new Set<string>(['Yes', 'No']);
const COUNTERPART_OPT_SET = new Set<string>(['Resident', 'Foreign']);
const WITHHOLDING_STATUS_SET = new Set<string>(['FullYear', 'PartialYear', 'Annualized']);
const TAX_OBJECT_CODE_RE = /^\d{2}-\d{3}-\d{2}$/;

function resolveDefaultWithholdingStatus(
  slip: Bpa1Entry,
): 'FullYear' | 'PartialYear' | 'Annualized' {
  if (slip.statusOfWithholding) {
    return slip.statusOfWithholding;
  }
  return slip.taxPeriodMonthStart === 1 && slip.taxPeriodMonthEnd === 12
    ? 'FullYear'
    : 'PartialYear';
}

function parseOptionalDecimal(
  issues: ValidationIssue[],
  path: string,
  value: DecimalInput | undefined,
  defaultValue: DecimalInput = 0,
): bigint {
  const res = tryParseDecimalToCents(value === undefined ? defaultValue : value);
  if (!res.ok) {
    issues.push({
      path,
      code: res.code,
      severity: 'error',
      message: res.message,
    });
    return 0n;
  }
  return res.cents;
}

export function validateBpa1(batch: Bpa1Batch): ValidationIssue[] {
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
      message: 'Batch BPA1 harus berisi minimal satu bukti potong tahunan pegawai tetap.',
    });
    return issues;
  }

  batch.slips.forEach((slip, idx) => {
    const p = `slips[${idx}]`;

    const workSecond = (slip.workForSecondEmployer ?? 'No').trim();
    if (!YES_NO_SET.has(workSecond)) {
      issues.push({
        path: `${p}.workForSecondEmployer`,
        code: 'INVALID_WORK_FOR_SECOND_EMPLOYER',
        severity: 'error',
        message: 'WorkForSecondEmployer harus "Yes" atau "No".',
      });
    }

    const startValid =
      Number.isInteger(slip.taxPeriodMonthStart) &&
      slip.taxPeriodMonthStart >= 1 &&
      slip.taxPeriodMonthStart <= 12;
    if (!startValid) {
      issues.push({
        path: `${p}.taxPeriodMonthStart`,
        code: 'INVALID_PERIOD_MONTH_START',
        severity: 'error',
        message: 'TaxPeriodMonthStart harus bilangan bulat 1 s.d. 12.',
      });
    }

    const endValid =
      Number.isInteger(slip.taxPeriodMonthEnd) &&
      slip.taxPeriodMonthEnd >= 1 &&
      slip.taxPeriodMonthEnd <= 12;
    if (!endValid) {
      issues.push({
        path: `${p}.taxPeriodMonthEnd`,
        code: 'INVALID_PERIOD_MONTH_END',
        severity: 'error',
        message: 'TaxPeriodMonthEnd harus bilangan bulat 1 s.d. 12.',
      });
    }

    if (startValid && endValid && slip.taxPeriodMonthStart > slip.taxPeriodMonthEnd) {
      issues.push({
        path: `${p}.taxPeriodMonthEnd`,
        code: 'INVALID_PERIOD_RANGE',
        severity: 'error',
        message: 'TaxPeriodMonthStart tidak boleh lebih besar dari TaxPeriodMonthEnd.',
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
        message: 'TaxPeriodYear harus 2024 s.d. 2100.',
      });
    }

    const cpOpt = (slip.counterpartOpt ?? 'Resident').trim();
    if (!COUNTERPART_OPT_SET.has(cpOpt)) {
      issues.push({
        path: `${p}.counterpartOpt`,
        code: 'INVALID_COUNTERPART_OPT',
        severity: 'error',
        message: 'CounterpartOpt harus "Resident" atau "Foreign".',
      });
    }

    const passport = slip.counterpartPassport?.trim() ?? '';
    if (cpOpt === 'Foreign' && !passport) {
      issues.push({
        path: `${p}.counterpartPassport`,
        code: 'MISSING_PASSPORT',
        severity: 'error',
        message: 'CounterpartPassport wajib diisi untuk pegawai Foreign.',
      });
    } else if (passport && hasIllegalXmlChars(passport)) {
      issues.push({
        path: `${p}.counterpartPassport`,
        code: 'ILLEGAL_XML_CHAR',
        severity: 'error',
        message: 'CounterpartPassport mengandung karakter kontrol XML tidak valid.',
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

    try {
      resolvePtkp(slip.ptkpStatus ?? '');
    } catch (e) {
      issues.push({
        path: `${p}.ptkpStatus`,
        code: 'INVALID_PTKP',
        severity: 'error',
        message: (e as Error).message,
      });
    }

    const status = (slip.statusOfWithholding ?? resolveDefaultWithholdingStatus(slip)).trim();
    if (!WITHHOLDING_STATUS_SET.has(status)) {
      issues.push({
        path: `${p}.statusOfWithholding`,
        code: 'INVALID_STATUS_OF_WITHHOLDING',
        severity: 'error',
        message: 'StatusOfWithholding harus "FullYear", "PartialYear", atau "Annualized".',
      });
    } else if (
      status === 'FullYear' &&
      startValid &&
      endValid &&
      (slip.taxPeriodMonthStart !== 1 || slip.taxPeriodMonthEnd !== 12)
    ) {
      issues.push({
        path: `${p}.statusOfWithholding`,
        code: 'FULL_YEAR_PERIOD_MISMATCH',
        severity: 'warning',
        message:
          'StatusOfWithholding "FullYear" biasanya untuk masa pajak 1 s.d. 12; pertimbangkan "PartialYear" atau "Annualized".',
      });
    }

    if (!slip.position || !slip.position.trim() || hasIllegalXmlChars(slip.position)) {
      issues.push({
        path: `${p}.position`,
        code: 'INVALID_POSITION',
        severity: 'error',
        message: 'Jabatan pegawai (CounterpartPosition) wajib diisi.',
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

    if (slip.numberOfMonths !== undefined) {
      const minMonths = status === 'Annualized' ? 1 : 0;
      if (
        !Number.isInteger(slip.numberOfMonths) ||
        slip.numberOfMonths < minMonths ||
        slip.numberOfMonths > 12
      ) {
        issues.push({
          path: `${p}.numberOfMonths`,
          code: 'INVALID_NUMBER_OF_MONTHS',
          severity: 'error',
          message: `NumberOfMonths harus bilangan bulat ${minMonths} s.d. 12.`,
        });
      }
    }

    const salaryRes = tryParseDecimalToCents(slip.salaryPensionJhtTht);
    if (!salaryRes.ok) {
      issues.push({
        path: `${p}.salaryPensionJhtTht`,
        code: salaryRes.code,
        severity: 'error',
        message: salaryRes.message,
      });
    }

    const grossUpOpt = (slip.grossUpOpt ?? 'No').trim();
    if (!YES_NO_SET.has(grossUpOpt)) {
      issues.push({
        path: `${p}.grossUpOpt`,
        code: 'INVALID_GROSS_UP_OPT',
        severity: 'error',
        message: 'GrossUpOpt harus "Yes" atau "No".',
      });
    }

    parseOptionalDecimal(issues, `${p}.incomeTaxBenefit`, slip.incomeTaxBenefit);
    parseOptionalDecimal(issues, `${p}.otherBenefit`, slip.otherBenefit);
    parseOptionalDecimal(issues, `${p}.honorarium`, slip.honorarium);
    parseOptionalDecimal(issues, `${p}.insurancePaidByEmployer`, slip.insurancePaidByEmployer);
    parseOptionalDecimal(issues, `${p}.natura`, slip.natura);
    parseOptionalDecimal(issues, `${p}.tantiemBonusThr`, slip.tantiemBonusThr);
    parseOptionalDecimal(
      issues,
      `${p}.pensionContributionJhtThtFee`,
      slip.pensionContributionJhtThtFee,
    );
    parseOptionalDecimal(issues, `${p}.zakat`, slip.zakat);

    const prevSlip = slip.prevWhTaxSlip?.trim() ?? '';
    if (prevSlip && hasIllegalXmlChars(prevSlip)) {
      issues.push({
        path: `${p}.prevWhTaxSlip`,
        code: 'ILLEGAL_XML_CHAR',
        severity: 'error',
        message: 'PrevWhTaxSlip mengandung karakter kontrol XML tidak valid.',
      });
    }

    const cert = (slip.taxCertificate ?? 'N/A').trim();
    if (!BPA1_CERT_SET.has(cert)) {
      issues.push({
        path: `${p}.taxCertificate`,
        code: 'INVALID_TAX_CERTIFICATE',
        severity: 'error',
        message: `TaxCertificate BPA1 harus salah satu dari: ${BPMP_TAX_CERTIFICATES.join(', ')}.`,
      });
    }

    const art21Res = tryParseDecimalToCents(slip.article21IncomeTax);
    if (!art21Res.ok) {
      issues.push({
        path: `${p}.article21IncomeTax`,
        code: art21Res.code,
        severity: 'error',
        message: art21Res.message,
      });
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
    } else if (endValid && Number.isInteger(slip.taxPeriodYear)) {
      const whDate = slip.withholdingDate.trim();
      const whYm = Number(whDate.slice(0, 4)) * 12 + Number(whDate.slice(5, 7));
      const endYm = slip.taxPeriodYear * 12 + slip.taxPeriodMonthEnd;
      if (whYm < endYm) {
        issues.push({
          path: `${p}.withholdingDate`,
          code: 'WITHHOLDING_BEFORE_PERIOD',
          severity: 'error',
          message: 'WithholdingDate tidak boleh sebelum masa pajak akhir (TaxPeriodMonthEnd).',
        });
      }
    }
  });

  return issues;
}

export function validateBpa1Batch(batch: Bpa1Batch): ValidationResult {
  const issues = validateBpa1(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return { valid: errors.length === 0, errors, warnings };
}

export interface Bpa1SlipSummary extends Pph21DecemberResult {
  index: number;
  counterpartTin: string;
  monthsWorked: number;
  priorWithheld: number;
  decemberSettlement: number;
}

export interface Bpa1BuildOutput {
  xml: string;
  count: number;
  totalGross: string;
  totalAnnualPph21: string;
  totalPriorWithheld: string;
  totalDecemberSettlement: string;
  slipsSummary: Bpa1SlipSummary[];
  warnings: ValidationIssue[];
}

function centsOrZero(value: DecimalInput | undefined): bigint {
  const res = tryParseDecimalToCents(value === undefined ? 0 : value);
  return res.ok ? res.cents : 0n;
}

export function buildBpa1Xml(batch: Bpa1Batch): Bpa1BuildOutput {
  const issues = validateBpa1(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  if (errors.length > 0) {
    throw new CoretaxValidationError(
      `Validasi BPA1 PPh 21 Tahunan gagal dengan ${errors.length} galat.`,
      issues,
    );
  }

  let totalGrossCents = 0n;
  let totalAnnualPph21Cents = 0n;
  let totalPriorWithheldCents = 0n;
  let totalDecemberSettlementCents = 0n;
  const slipsSummary: Bpa1SlipSummary[] = [];

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<A1Bulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
    xmlTag('TIN', batch.tin.trim(), '\t'),
    '\t<ListOfA1>',
  ];

  batch.slips.forEach((slip, idx) => {
    const ptkp = resolvePtkp(slip.ptkpStatus);
    const workSecond = (slip.workForSecondEmployer ?? 'No').trim();
    const cpOpt = (slip.counterpartOpt ?? 'Resident').trim();
    const passport =
      slip.counterpartPassport && slip.counterpartPassport.trim() !== ''
        ? slip.counterpartPassport.trim()
        : null;
    const status = (slip.statusOfWithholding ?? resolveDefaultWithholdingStatus(slip)).trim();
    const objCode = (slip.taxObjectCode ?? '21-100-01').trim();
    const monthsWorked = slip.taxPeriodMonthEnd - slip.taxPeriodMonthStart + 1;
    const numberOfMonths =
      slip.numberOfMonths !== undefined
        ? slip.numberOfMonths
        : status === 'Annualized'
          ? monthsWorked
          : 0;

    const salaryCents = centsOrZero(slip.salaryPensionJhtTht);
    const grossUpOpt = (slip.grossUpOpt ?? 'No').trim();
    const incomeTaxBenefitCents = centsOrZero(slip.incomeTaxBenefit);
    const otherBenefitCents = centsOrZero(slip.otherBenefit);
    const honorariumCents = centsOrZero(slip.honorarium);
    const insuranceCents = centsOrZero(slip.insurancePaidByEmployer);
    const naturaCents = centsOrZero(slip.natura);
    const tantiemCents = centsOrZero(slip.tantiemBonusThr);
    const pensionCents = centsOrZero(slip.pensionContributionJhtThtFee);
    const zakatCents = centsOrZero(slip.zakat);
    const priorTaxCents = centsOrZero(slip.article21IncomeTax);

    const slipGrossCents =
      salaryCents +
      incomeTaxBenefitCents +
      otherBenefitCents +
      honorariumCents +
      insuranceCents +
      naturaCents +
      tantiemCents;

    const recon = calculatePph21DecemberReconciliation({
      annualGross: Number(slipGrossCents / 100n),
      ptkpStatus: ptkp.code,
      withheldJanNov: Number(priorTaxCents / 100n),
      pensionAnnual: Number(pensionCents / 100n),
      zakatAnnual: Number(zakatCents / 100n),
      monthsWorked,
    });

    const annualPph21Cents = BigInt(recon.annualPph21) * 100n;
    const settlementCents = annualPph21Cents - priorTaxCents;

    totalGrossCents += slipGrossCents;
    totalAnnualPph21Cents += annualPph21Cents;
    totalPriorWithheldCents += priorTaxCents;
    totalDecemberSettlementCents += settlementCents;

    slipsSummary.push({
      ...recon,
      index: idx,
      counterpartTin: slip.counterpartTin.trim(),
      monthsWorked,
      priorWithheld: recon.withheldJanNov,
      decemberSettlement: recon.pph21December,
    });

    const prevWhTaxSlip =
      slip.prevWhTaxSlip && slip.prevWhTaxSlip.trim() !== '' ? slip.prevWhTaxSlip.trim() : null;

    lines.push('\t\t<A1>');
    lines.push(xmlTag('WorkForSecondEmployer', workSecond, '\t\t\t'));
    lines.push(xmlTag('TaxPeriodMonthStart', String(slip.taxPeriodMonthStart), '\t\t\t'));
    lines.push(xmlTag('TaxPeriodMonthEnd', String(slip.taxPeriodMonthEnd), '\t\t\t'));
    lines.push(xmlTag('TaxPeriodYear', String(slip.taxPeriodYear), '\t\t\t'));
    lines.push(xmlTag('CounterpartOpt', cpOpt, '\t\t\t'));
    lines.push(xmlTag('CounterpartPassport', passport, '\t\t\t', { nillable: true }));
    lines.push(xmlTag('CounterpartTin', slip.counterpartTin.trim(), '\t\t\t'));
    lines.push(xmlTag('TaxExemptOpt', ptkp.code, '\t\t\t'));
    lines.push(xmlTag('StatusOfWithholding', status, '\t\t\t'));
    lines.push(xmlTag('CounterpartPosition', slip.position.trim(), '\t\t\t'));
    lines.push(xmlTag('TaxObjectCode', objCode, '\t\t\t'));
    lines.push(xmlTag('NumberOfMonths', String(numberOfMonths), '\t\t\t'));
    lines.push(xmlTag('SalaryPensionJhtTht', centsToXmlString(salaryCents), '\t\t\t'));
    lines.push(xmlTag('GrossUpOpt', grossUpOpt, '\t\t\t'));
    lines.push(xmlTag('IncomeTaxBenefit', centsToXmlString(incomeTaxBenefitCents), '\t\t\t'));
    lines.push(xmlTag('OtherBenefit', centsToXmlString(otherBenefitCents), '\t\t\t'));
    lines.push(xmlTag('Honorarium', centsToXmlString(honorariumCents), '\t\t\t'));
    lines.push(xmlTag('InsurancePaidByEmployer', centsToXmlString(insuranceCents), '\t\t\t'));
    lines.push(xmlTag('Natura', centsToXmlString(naturaCents), '\t\t\t'));
    lines.push(xmlTag('TantiemBonusThr', centsToXmlString(tantiemCents), '\t\t\t'));
    lines.push(
      xmlTag('PensionContributionJhtThtFee', centsToXmlString(pensionCents), '\t\t\t'),
    );
    lines.push(xmlTag('Zakat', centsToXmlString(zakatCents), '\t\t\t'));
    lines.push(xmlTag('PrevWhTaxSlip', prevWhTaxSlip, '\t\t\t', { nillable: true }));
    lines.push(xmlTag('TaxCertificate', (slip.taxCertificate ?? 'N/A').trim(), '\t\t\t'));
    lines.push(xmlTag('Article21IncomeTax', centsToXmlString(priorTaxCents), '\t\t\t'));
    lines.push(xmlTag('IDPlaceOfBusinessActivity', slip.idTku.trim(), '\t\t\t'));
    lines.push(xmlTag('WithholdingDate', slip.withholdingDate.trim(), '\t\t\t'));
    lines.push('\t\t</A1>');
  });

  lines.push('\t</ListOfA1>');
  lines.push('</A1Bulk>');

  return {
    xml: lines.join('\n'),
    count: batch.slips.length,
    totalGross: centsToXmlString(totalGrossCents),
    totalAnnualPph21: centsToXmlString(totalAnnualPph21Cents),
    totalPriorWithheld: centsToXmlString(totalPriorWithheldCents),
    totalDecemberSettlement: centsToXmlString(totalDecemberSettlementCents),
    slipsSummary,
    warnings,
  };
}

export function parseBpa1Xml(xml: string): Bpa1Batch {
  const parsed = parseXmlSafe(xml);
  const root = parsed['A1Bulk'] as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') {
    throw new Error('Root element <A1Bulk> tidak ditemukan.');
  }

  const tin = xmlText(root['TIN']);
  const listContainer = root['ListOfA1'] as Record<string, unknown> | undefined;
  const rawList = asArray(
    listContainer?.['A1'] as Record<string, unknown> | Record<string, unknown>[] | undefined,
  );

  const slips: Bpa1Entry[] = rawList.map((a) => ({
    workForSecondEmployer: (xmlText(a['WorkForSecondEmployer']) || 'No') as 'Yes' | 'No',
    taxPeriodMonthStart: Number(xmlText(a['TaxPeriodMonthStart'])),
    taxPeriodMonthEnd: Number(xmlText(a['TaxPeriodMonthEnd'])),
    taxPeriodYear: Number(xmlText(a['TaxPeriodYear'])),
    counterpartOpt: (xmlText(a['CounterpartOpt']) || 'Resident') as 'Resident' | 'Foreign',
    counterpartPassport: xmlNullableText(a['CounterpartPassport']),
    counterpartTin: xmlText(a['CounterpartTin']),
    ptkpStatus: xmlText(a['TaxExemptOpt']),
    statusOfWithholding: (xmlText(a['StatusOfWithholding']) ||
      'FullYear') as Bpa1Entry['statusOfWithholding'],
    position: xmlText(a['CounterpartPosition']),
    taxObjectCode: xmlText(a['TaxObjectCode']) || '21-100-01',
    numberOfMonths: Number(xmlText(a['NumberOfMonths']) || '0'),
    salaryPensionJhtTht: xmlText(a['SalaryPensionJhtTht']),
    grossUpOpt: (xmlText(a['GrossUpOpt']) || 'No') as 'Yes' | 'No',
    incomeTaxBenefit: xmlText(a['IncomeTaxBenefit']) || '0',
    otherBenefit: xmlText(a['OtherBenefit']) || '0',
    honorarium: xmlText(a['Honorarium']) || '0',
    insurancePaidByEmployer: xmlText(a['InsurancePaidByEmployer']) || '0',
    natura: xmlText(a['Natura']) || '0',
    tantiemBonusThr: xmlText(a['TantiemBonusThr']) || '0',
    pensionContributionJhtThtFee: xmlText(a['PensionContributionJhtThtFee']) || '0',
    zakat: xmlText(a['Zakat']) || '0',
    prevWhTaxSlip: xmlNullableText(a['PrevWhTaxSlip']),
    taxCertificate: xmlText(a['TaxCertificate']) || 'N/A',
    article21IncomeTax: xmlText(a['Article21IncomeTax']) || '0',
    idTku: xmlText(a['IDPlaceOfBusinessActivity']),
    withholdingDate: xmlText(a['WithholdingDate']),
  }));

  return { tin, slips };
}
