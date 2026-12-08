import { GOODS_SERVICES, UNITS } from '../data/djp-reference.js';
import {
  isExactDigits,
  normalizeReturnDateToDmyDash,
  validateFakturNumber17,
  validateNpwp16,
} from './identifiers.js';
import {
  CoretaxValidationError,
  type DecimalInput,
  type ReturBatch,
  type ReturDocument,
  type ReturItemRow,
  type ValidationIssue,
  type ValidationResult,
} from './types.js';
import {
  absBigInt,
  asArray,
  centsToXmlString,
  hasIllegalXmlChars,
  parseXmlSafe,
  roundRatioToWholeRupiahCents,
  tryParseDecimalToCents,
  xmlTag,
  xmlText,
} from './xml-utils.js';

const ONE_RUPIAH_CENTS = 100n;

interface ComputedReturRow {
  type: 'A' | 'B';
  name: string;
  code: string;
  quantityCents: bigint;
  unit: string;
  unitPriceCents: bigint;
  stlgRateCents: bigint;
  returnQuantityCents: bigint;
  returnDiscountCents: bigint;
  returnTaxBaseCents: bigint;
  returnOtherTaxBaseCents: bigint;
  useOtherTaxBase: boolean;
  returnVatCents: bigint;
  returnStlgCents: bigint;
}

function computeReturRows(rows: ReturItemRow[]): ComputedReturRow[] {
  return rows.map((row) => {
    const qty = tryParseDecimalToCents(row.quantity);
    const price = tryParseDecimalToCents(row.unitPrice);
    const retQty = tryParseDecimalToCents(row.returnQuantity);
    const retDisc = tryParseDecimalToCents(row.returnDiscount ?? 0);
    const stlgRate = tryParseDecimalToCents(row.stlgRate ?? 0);

    const qtyCents = qty.ok ? qty.cents : 0n;
    const priceCents = price.ok ? price.cents : 0n;
    const retQtyCents = retQty.ok ? retQty.cents : 0n;
    const retDiscCents = retDisc.ok ? retDisc.cents : 0n;
    const stlgRateCents = stlgRate.ok ? stlgRate.cents : 0n;

    const grossRetCents = (priceCents * retQtyCents + 50n) / 100n;
    const autoTaxBase = grossRetCents >= retDiscCents ? grossRetCents - retDiscCents : 0n;
    const taxBaseRes = row.returnTaxBase !== undefined ? tryParseDecimalToCents(row.returnTaxBase) : null;
    const returnTaxBaseCents = taxBaseRes?.ok ? taxBaseRes.cents : autoTaxBase;

    const useOther = row.useOtherTaxBase ?? false;
    const autoOtherBase = useOther
      ? roundRatioToWholeRupiahCents(returnTaxBaseCents, 11n, 12n)
      : returnTaxBaseCents;
    const otherRes = row.returnOtherTaxBase !== undefined ? tryParseDecimalToCents(row.returnOtherTaxBase) : null;
    const returnOtherTaxBaseCents = otherRes?.ok ? otherRes.cents : autoOtherBase;

    const autoVat = roundRatioToWholeRupiahCents(returnOtherTaxBaseCents, 1200n, 10000n);
    const vatRes = row.returnVat !== undefined ? tryParseDecimalToCents(row.returnVat) : null;
    const returnVatCents = vatRes?.ok ? vatRes.cents : autoVat;

    const autoStlg = roundRatioToWholeRupiahCents(returnOtherTaxBaseCents, stlgRateCents, 10000n);
    const stlgRes = row.returnStlg !== undefined ? tryParseDecimalToCents(row.returnStlg) : null;
    const returnStlgCents = stlgRes?.ok ? stlgRes.cents : autoStlg;

    return {
      type: row.type ?? 'A',
      name: row.name,
      code: (row.code ?? '000000').trim(),
      quantityCents: qtyCents,
      unit: row.unit,
      unitPriceCents: priceCents,
      stlgRateCents,
      returnQuantityCents: retQtyCents,
      returnDiscountCents: retDiscCents,
      returnTaxBaseCents,
      returnOtherTaxBaseCents,
      useOtherTaxBase: useOther,
      returnVatCents,
      returnStlgCents,
    };
  });
}

export function validateRetur(batch: ReturBatch): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const buyerCheck = validateNpwp16(batch.buyerTin ?? '');
  if (!buyerCheck.valid || buyerCheck.isZeroPlaceholder) {
    issues.push({
      path: 'buyerTin',
      code: 'INVALID_BUYER_TIN',
      severity: 'error',
      message: buyerCheck.reason ?? 'NPWP pembeli/pembuat retur harus 16 digit valid.',
    });
  }

  if (!Array.isArray(batch.returns) || batch.returns.length === 0) {
    issues.push({
      path: 'returns',
      code: 'EMPTY_RETURNS',
      severity: 'error',
      message: 'Batch retur harus berisi minimal satu dokumen retur faktur masukan.',
    });
    return issues;
  }

  batch.returns.forEach((ret, idx) => {
    const p = `returns[${idx}]`;
    const invNumCheck = validateFakturNumber17(ret.invoiceNumber ?? '');
    if (!invNumCheck.valid) {
      issues.push({
        path: `${p}.invoiceNumber`,
        code: 'INVALID_INVOICE_NUMBER',
        severity: 'error',
        message: invNumCheck.reason ?? 'Nomor faktur pajak harus 17 digit.',
      });
    }

    const sellerCheck = validateNpwp16(ret.sellerTin ?? '');
    if (!sellerCheck.valid || sellerCheck.isZeroPlaceholder) {
      issues.push({
        path: `${p}.sellerTin`,
        code: 'INVALID_SELLER_TIN',
        severity: 'error',
        message: sellerCheck.reason ?? 'NPWP penjual harus 16 digit valid.',
      });
    }

    const dmyDate = normalizeReturnDateToDmyDash(ret.returnDate ?? '');
    if (!dmyDate) {
      issues.push({
        path: `${p}.returnDate`,
        code: 'INVALID_RETURN_DATE',
        severity: 'error',
        message: 'Tanggal retur harus berformat DD-MM-YYYY atau YYYY-MM-DD yang valid.',
      });
    }

    if (!Array.isArray(ret.rows) || ret.rows.length === 0) {
      issues.push({
        path: `${p}.rows`,
        code: 'EMPTY_RETUR_ROWS',
        severity: 'error',
        message: 'Dokumen retur harus berisi minimal satu baris barang/jasa yang diretur.',
      });
      return;
    }

    ret.rows.forEach((row, rIdx) => {
      const rp = `${p}.rows[${rIdx}]`;
      const rowType = row.type ?? 'A';
      if (!GOODS_SERVICES.has(rowType)) {
        issues.push({
          path: `${rp}.type`,
          code: 'INVALID_TYPE',
          severity: 'error',
          message: 'Tipe baris retur harus "A" (Barang) atau "B" (Jasa).',
        });
      }
      if (!row.name || !row.name.trim() || hasIllegalXmlChars(row.name)) {
        issues.push({
          path: `${rp}.name`,
          code: 'INVALID_ITEM_NAME',
          severity: 'error',
          message: 'Nama barang/jasa wajib diisi dan bebas karakter kontrol XML.',
        });
      }
      if (!isExactDigits((row.code ?? '000000').trim(), 6)) {
        issues.push({
          path: `${rp}.code`,
          code: 'INVALID_ITEM_CODE',
          severity: 'error',
          message: 'Kode barang/jasa harus 6 digit angka.',
        });
      }
      if (!UNITS.has(row.unit)) {
        issues.push({
          path: `${rp}.unit`,
          code: 'INVALID_UNIT',
          severity: 'error',
          message: `Satuan "${row.unit}" tidak terdaftar pada referensi DJP (UM.0001..UM.0039).`,
        });
      }

      const q = tryParseDecimalToCents(row.quantity);
      const up = tryParseDecimalToCents(row.unitPrice);
      const rq = tryParseDecimalToCents(row.returnQuantity);
      const rd = tryParseDecimalToCents(row.returnDiscount ?? 0);
      const sr = tryParseDecimalToCents(row.stlgRate ?? 0);
      for (const [k, res] of [
        ['quantity', q],
        ['unitPrice', up],
        ['returnQuantity', rq],
        ['returnDiscount', rd],
        ['stlgRate', sr],
      ] as const) {
        if (!res.ok) {
          issues.push({ path: `${rp}.${k}`, code: res.code, severity: 'error', message: res.message });
        }
      }
      if (q.ok && rq.ok) {
        if (rq.cents <= 0n) {
          issues.push({
            path: `${rp}.returnQuantity`,
            code: 'NON_POSITIVE_RETURN_QTY',
            severity: 'error',
            message: 'Jumlah retur harus lebih besar dari 0.',
          });
        } else if (rq.cents > q.cents) {
          issues.push({
            path: `${rp}.returnQuantity`,
            code: 'RETURN_QTY_EXCEEDS_ORIG',
            severity: 'error',
            message: 'Jumlah retur tidak boleh melebihi jumlah asal di faktur pajak.',
          });
        }
      }
      if (up.ok && rq.ok && rd.ok) {
        const grossRet = (up.cents * rq.cents + 50n) / 100n;
        if (rd.cents > grossRet) {
          issues.push({
            path: `${rp}.returnDiscount`,
            code: 'RETURN_DISCOUNT_EXCEEDS_GROSS',
            severity: 'error',
            message: 'Diskon retur tidak boleh melebihi harga satuan x jumlah retur.',
          });
        }
      }

      if (row.returnTaxBase !== undefined) {
        const r = tryParseDecimalToCents(row.returnTaxBase);
        if (!r.ok) issues.push({ path: `${rp}.returnTaxBase`, code: r.code, severity: 'error', message: r.message });
      }
      if (row.returnOtherTaxBase !== undefined) {
        const r = tryParseDecimalToCents(row.returnOtherTaxBase);
        if (!r.ok) issues.push({ path: `${rp}.returnOtherTaxBase`, code: r.code, severity: 'error', message: r.message });
      }
      if (row.returnVat !== undefined) {
        const r = tryParseDecimalToCents(row.returnVat);
        if (!r.ok) issues.push({ path: `${rp}.returnVat`, code: r.code, severity: 'error', message: r.message });
      }
      if (row.returnStlg !== undefined) {
        const r = tryParseDecimalToCents(row.returnStlg);
        if (!r.ok) issues.push({ path: `${rp}.returnStlg`, code: r.code, severity: 'error', message: r.message });
      }
    });

    const computed = computeReturRows(ret.rows);
    const sumTaxBase = computed.reduce((s, r) => s + r.returnTaxBaseCents, 0n);
    const sumOtherTaxBase = computed.reduce((s, r) => s + r.returnOtherTaxBaseCents, 0n);
    const sumVat = computed.reduce((s, r) => s + r.returnVatCents, 0n);
    const sumStlg = computed.reduce((s, r) => s + r.returnStlgCents, 0n);

    const checkParityTotals = (
      checks: Array<[string, DecimalInput | undefined, bigint]>,
      pathPrefix: string,
      code: string,
      label: string,
    ) => {
      for (const [k, rawVal, expected] of checks) {
        if (rawVal === undefined) continue;
        const parsed = tryParseDecimalToCents(rawVal);
        if (!parsed.ok) {
          issues.push({
            path: `${pathPrefix}.${k}`,
            code: parsed.code,
            severity: 'error',
            message: parsed.message,
          });
        } else if (absBigInt(parsed.cents - expected) >= ONE_RUPIAH_CENTS) {
          issues.push({
            path: `${pathPrefix}.${k}`,
            code,
            severity: 'error',
            message: `Total ${label} ${k} (${centsToXmlString(parsed.cents)}) tidak cocok dengan jumlah baris (${centsToXmlString(expected)}).`,
          });
        }
      }
    };

    checkParityTotals(
      [
        ['returnTaxBase', ret.returnTaxBase, sumTaxBase],
        ['returnOtherTaxBase', ret.returnOtherTaxBase, sumOtherTaxBase],
        ['returnVat', ret.returnVat, sumVat],
        ['returnStlg', ret.returnStlg, sumStlg],
      ],
      p,
      'HEADER_FOOTER_PARITY',
      'header',
    );

    if (ret.footer) {
      checkParityTotals(
        [
          ['returnTaxBaseTotal', ret.footer.returnTaxBaseTotal, sumTaxBase],
          ['returnOtherTaxBaseTotal', ret.footer.returnOtherTaxBaseTotal, sumOtherTaxBase],
          ['returnVatTotal', ret.footer.returnVatTotal, sumVat],
          ['returnStlgTotal', ret.footer.returnStlgTotal, sumStlg],
        ],
        `${p}.footer`,
        'FOOTER_ROW_PARITY',
        'footer',
      );
    }
  });

  return issues;
}

export function validateReturBatch(batch: ReturBatch): ValidationResult {
  const issues = validateRetur(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return { valid: errors.length === 0, errors, warnings };
}

export function buildReturXml(batch: ReturBatch): string {
  const issues = validateRetur(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new CoretaxValidationError(
      `Validasi Retur Faktur Pajak gagal dengan ${errors.length} galat.`,
      issues,
    );
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<InputTaxInvoiceReturn>',
    xmlTag('TIN', batch.buyerTin.trim(), '\t'),
    '\t<InputReturnDataList>',
  ];

  for (const ret of batch.returns) {
    const computed = computeReturRows(ret.rows);
    const sumTaxBase = computed.reduce((s, r) => s + r.returnTaxBaseCents, 0n);
    const sumOtherTaxBase = computed.reduce((s, r) => s + r.returnOtherTaxBaseCents, 0n);
    const sumVat = computed.reduce((s, r) => s + r.returnVatCents, 0n);
    const sumStlg = computed.reduce((s, r) => s + r.returnStlgCents, 0n);

    const docTaxBase = ret.returnTaxBase !== undefined
      ? tryParseDecimalToCents(ret.returnTaxBase)
      : null;
    const docOther = ret.returnOtherTaxBase !== undefined
      ? tryParseDecimalToCents(ret.returnOtherTaxBase)
      : null;
    const docVat = ret.returnVat !== undefined
      ? tryParseDecimalToCents(ret.returnVat)
      : null;
    const docStlg = ret.returnStlg !== undefined
      ? tryParseDecimalToCents(ret.returnStlg)
      : null;

    const headTaxBase = docTaxBase?.ok ? docTaxBase.cents : sumTaxBase;
    const headOther = docOther?.ok ? docOther.cents : sumOtherTaxBase;
    const headVat = docVat?.ok ? docVat.cents : sumVat;
    const headStlg = docStlg?.ok ? docStlg.cents : sumStlg;

    const dmyDate = normalizeReturnDateToDmyDash(ret.returnDate)!;

    lines.push('\t\t<InputReturnData>');
    lines.push('\t\t\t<TransactionDocumentData>');
    lines.push(xmlTag('InvoiceNumber', ret.invoiceNumber.trim(), '\t\t\t\t'));
    lines.push(xmlTag('SellerTIN', ret.sellerTin.trim(), '\t\t\t\t'));
    lines.push(xmlTag('ReturnDate', dmyDate, '\t\t\t\t'));
    lines.push(xmlTag('ReturnTaxBase', centsToXmlString(headTaxBase), '\t\t\t\t'));
    lines.push(xmlTag('ReturnOtherTaxBase', centsToXmlString(headOther), '\t\t\t\t'));
    lines.push(xmlTag('ReturnVAT', centsToXmlString(headVat), '\t\t\t\t'));
    lines.push(xmlTag('ReturnSTLG', centsToXmlString(headStlg), '\t\t\t\t'));
    lines.push('\t\t\t</TransactionDocumentData>');
    lines.push('\t\t\t<TransactionDetailsData>');

    for (const r of computed) {
      lines.push('\t\t\t\t<Rows>');
      lines.push(xmlTag('Type', r.type, '\t\t\t\t\t'));
      lines.push(xmlTag('Name', r.name.trim(), '\t\t\t\t\t'));
      lines.push(xmlTag('Code', r.code, '\t\t\t\t\t'));
      lines.push(xmlTag('Quantity', centsToXmlString(r.quantityCents), '\t\t\t\t\t'));
      lines.push(xmlTag('Unit', r.unit.trim(), '\t\t\t\t\t'));
      lines.push(xmlTag('UnitPrice', centsToXmlString(r.unitPriceCents), '\t\t\t\t\t'));
      lines.push(xmlTag('STLGRate', centsToXmlString(r.stlgRateCents), '\t\t\t\t\t'));
      lines.push(xmlTag('ReturnQuantity', centsToXmlString(r.returnQuantityCents), '\t\t\t\t\t'));
      lines.push(xmlTag('ReturnDiscount', centsToXmlString(r.returnDiscountCents), '\t\t\t\t\t'));
      lines.push(xmlTag('ReturnTaxBase', centsToXmlString(r.returnTaxBaseCents), '\t\t\t\t\t'));
      lines.push(xmlTag('ReturnOtherTaxBase', centsToXmlString(r.returnOtherTaxBaseCents), '\t\t\t\t\t'));
      lines.push(xmlTag('ReturnOtherTaxBaseCheck', r.useOtherTaxBase ? 'true' : 'false', '\t\t\t\t\t'));
      lines.push(xmlTag('ReturnVAT', centsToXmlString(r.returnVatCents), '\t\t\t\t\t'));
      lines.push(xmlTag('ReturnSTLG', centsToXmlString(r.returnStlgCents), '\t\t\t\t\t'));
      lines.push('\t\t\t\t</Rows>');
    }

    lines.push('\t\t\t\t<FooterRow>');
    lines.push(xmlTag('ReturnTaxBaseTotal', centsToXmlString(sumTaxBase), '\t\t\t\t\t'));
    lines.push(xmlTag('ReturnOtherTaxBaseTotal', centsToXmlString(sumOtherTaxBase), '\t\t\t\t\t'));
    lines.push(xmlTag('ReturnVATTotal', centsToXmlString(sumVat), '\t\t\t\t\t'));
    lines.push(xmlTag('ReturnSTLGTotal', centsToXmlString(sumStlg), '\t\t\t\t\t'));
    lines.push('\t\t\t\t</FooterRow>');
    lines.push('\t\t\t</TransactionDetailsData>');
    lines.push('\t\t</InputReturnData>');
  }

  lines.push('\t</InputReturnDataList>');
  lines.push('</InputTaxInvoiceReturn>');
  return lines.join('\n');
}

export function parseReturXml(xml: string): ReturBatch {
  const parsed = parseXmlSafe(xml);
  const root = parsed['InputTaxInvoiceReturn'] as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') {
    throw new Error('Root element <InputTaxInvoiceReturn> tidak ditemukan.');
  }
  const buyerTin = xmlText(root['TIN']);
  const listContainer = root['InputReturnDataList'] as Record<string, unknown> | undefined;
  const rawList = asArray(
    listContainer?.['InputReturnData'] as Record<string, unknown> | Record<string, unknown>[] | undefined,
  );

  const returns: ReturDocument[] = rawList.map((entry) => {
    const doc = (entry['TransactionDocumentData'] as Record<string, unknown> | undefined) ?? {};
    const details = (entry['TransactionDetailsData'] as Record<string, unknown> | undefined) ?? {};
    const rawRows = asArray(details['Rows'] as Record<string, unknown> | Record<string, unknown>[] | undefined);

    const rows: ReturItemRow[] = rawRows.map((r) => ({
      type: (xmlText(r['Type']) || 'A') as 'A' | 'B',
      name: xmlText(r['Name']),
      code: xmlText(r['Code']) || '000000',
      quantity: xmlText(r['Quantity']),
      unit: xmlText(r['Unit']),
      unitPrice: xmlText(r['UnitPrice']),
      stlgRate: xmlText(r['STLGRate']) || '0',
      returnQuantity: xmlText(r['ReturnQuantity']),
      returnDiscount: xmlText(r['ReturnDiscount']) || '0',
      returnTaxBase: xmlText(r['ReturnTaxBase']),
      returnOtherTaxBase: xmlText(r['ReturnOtherTaxBase']),
      useOtherTaxBase: xmlText(r['ReturnOtherTaxBaseCheck']) === 'true',
      returnVat: xmlText(r['ReturnVAT']),
      returnStlg: xmlText(r['ReturnSTLG']) || '0',
    }));

    const rawFooter = details['FooterRow'];
    const footerNode = Array.isArray(rawFooter) ? rawFooter[0] : rawFooter;
    let footer: ReturDocument['footer'] | undefined;
    if (footerNode && typeof footerNode === 'object') {
      const fr = footerNode as Record<string, unknown>;
      const readFooterField = (key: string): string | undefined => {
        if (!(key in fr)) return undefined;
        const txt = xmlText(fr[key]);
        return txt === '' ? undefined : txt;
      };
      const extracted = {
        returnTaxBaseTotal: readFooterField('ReturnTaxBaseTotal'),
        returnOtherTaxBaseTotal: readFooterField('ReturnOtherTaxBaseTotal'),
        returnVatTotal: readFooterField('ReturnVATTotal'),
        returnStlgTotal: readFooterField('ReturnSTLGTotal'),
      };
      if (
        extracted.returnTaxBaseTotal !== undefined ||
        extracted.returnOtherTaxBaseTotal !== undefined ||
        extracted.returnVatTotal !== undefined ||
        extracted.returnStlgTotal !== undefined
      ) {
        footer = extracted;
      }
    }

    return {
      invoiceNumber: xmlText(doc['InvoiceNumber']),
      sellerTin: xmlText(doc['SellerTIN']),
      returnDate: xmlText(doc['ReturnDate']),
      returnTaxBase: xmlText(doc['ReturnTaxBase']),
      returnOtherTaxBase: xmlText(doc['ReturnOtherTaxBase']),
      returnVat: xmlText(doc['ReturnVAT']),
      returnStlg: xmlText(doc['ReturnSTLG']) || '0',
      ...(footer ? { footer } : {}),
      rows,
    };
  });

  return { buyerTin, returns };
}
