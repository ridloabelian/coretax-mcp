import { parseTaxInvoiceXml } from './faktur.js';
import { parseReturXml } from './retur.js';
import type { DecimalInput, ReturDocument } from './types.js';
import { centsToXmlString, parseDecimalToCents } from './xml-utils.js';

export interface ManualVatEntry {
  reference?: string;
  trxCode?: string;
  taxBase: DecimalInput;
  vat: DecimalInput;
  stlg?: DecimalInput;
  creditable?: boolean;
}

export interface ReconcileSptPpnInput {
  outputInvoicesXml?: string[];
  inputInvoicesXml?: string[];
  outputReturnsXml?: string[];
  inputReturnsXml?: string[];
  manualOutputEntries?: ManualVatEntry[];
  manualInputEntries?: ManualVatEntry[];
  priorPeriodCompensation?: DecimalInput;
  taxPrepayments?: DecimalInput;
}

export interface TrxBucketSummary {
  trxCode: string;
  invoiceCount: number;
  taxBase: string;
  vat: string;
  stlg: string;
  bucket: 'self_collected' | 'collector' | 'not_collected' | 'exempt';
}

export interface SptPpnReconciliationResult {
  vatOutputSelfCollected: string;
  vatOutputCollector: string;
  vatOutputNotCollected: string;
  vatOutputExempt: string;
  outputReturnsVat: string;
  netVatOutput: string;
  vatInputCreditable: string;
  vatInputNonCreditable: string;
  inputReturnsVat: string;
  netVatInput: string;
  priorPeriodCompensation: string;
  taxPrepayments: string;
  vatBalance: string;
  status: 'kurang_bayar' | 'lebih_bayar' | 'nihil';
  totalStlgOutput: string;
  byTrxCode: TrxBucketSummary[];
  warnings: string[];
}

const NON_CREDITABLE_INPUT_TRX_CODES = new Set(['05', '07', '08']);

function classifyTrxBucket(trxCode: string): TrxBucketSummary['bucket'] {
  if (trxCode === '02' || trxCode === '03') return 'collector';
  if (trxCode === '07') return 'not_collected';
  if (trxCode === '08') return 'exempt';
  return 'self_collected';
}

function extractReturVatCents(ret: ReturDocument, label: string): bigint {
  if (ret.returnVat !== undefined && ret.returnVat !== '') {
    return parseDecimalToCents(ret.returnVat, `${label}.returnVat`);
  }
  let total = 0n;
  for (const r of ret.rows) {
    total += parseDecimalToCents(r.returnVat ?? 0, `${label}.row.returnVat`);
  }
  return total;
}

export function reconcileSptMasaPpn(input: ReconcileSptPpnInput): SptPpnReconciliationResult {
  const warnings: string[] = [];

  let vatOutSelf = 0n;
  let vatOutCollector = 0n;
  let vatOutNotCollected = 0n;
  let vatOutExempt = 0n;
  let stlgOutTotal = 0n;

  const trxBuckets = new Map<
    string,
    { count: number; taxBase: bigint; vat: bigint; stlg: bigint; bucket: TrxBucketSummary['bucket'] }
  >();
  const seenOutputRefs = new Set<string>();

  const recordOutput = (trxCode: string, taxBase: bigint, vat: bigint, stlg: bigint, ref?: string) => {
    if (ref) {
      if (seenOutputRefs.has(ref)) {
        warnings.push(`Duplikat referensi faktur keluaran terdeteksi: "${ref}".`);
      }
      seenOutputRefs.add(ref);
    }
    const bucket = classifyTrxBucket(trxCode);
    if (bucket === 'self_collected') vatOutSelf += vat;
    else if (bucket === 'collector') vatOutCollector += vat;
    else if (bucket === 'not_collected') vatOutNotCollected += vat;
    else vatOutExempt += vat;

    stlgOutTotal += stlg;

    const existing = trxBuckets.get(trxCode) ?? {
      count: 0,
      taxBase: 0n,
      vat: 0n,
      stlg: 0n,
      bucket,
    };
    existing.count += 1;
    existing.taxBase += taxBase;
    existing.vat += vat;
    existing.stlg += stlg;
    trxBuckets.set(trxCode, existing);
  };

  for (const xml of input.outputInvoicesXml ?? []) {
    const batch = parseTaxInvoiceXml(xml);
    for (const inv of batch.invoices) {
      let invTaxBase = 0n;
      let invVat = 0n;
      let invStlg = 0n;
      for (const item of inv.items) {
        invTaxBase += parseDecimalToCents(item.taxBase, 'output.taxBase');
        invVat += parseDecimalToCents(item.vat, 'output.vat');
        invStlg += parseDecimalToCents(item.stlg ?? 0, 'output.stlg');
      }
      recordOutput(inv.transactionCode, invTaxBase, invVat, invStlg, inv.reference || undefined);
    }
  }

  for (const entry of input.manualOutputEntries ?? []) {
    const trx = (entry.trxCode ?? '04').trim();
    const tb = parseDecimalToCents(entry.taxBase, 'manualOutput.taxBase');
    const vat = parseDecimalToCents(entry.vat, 'manualOutput.vat');
    const stlg = parseDecimalToCents(entry.stlg ?? 0, 'manualOutput.stlg');
    recordOutput(trx, tb, vat, stlg, entry.reference);
  }

  let outReturnsVat = 0n;
  for (const xml of input.outputReturnsXml ?? []) {
    const batch = parseReturXml(xml);
    for (const ret of batch.returns) {
      const retVat = extractReturVatCents(ret, 'outputReturn');
      const trxCode = ret.invoiceNumber.trim().slice(0, 2);
      const bucket = classifyTrxBucket(trxCode);
      if (bucket === 'self_collected') {
        outReturnsVat += retVat;
      } else {
        warnings.push(
          `Retur faktur keluaran ${ret.invoiceNumber.trim() || '(tanpa nomor)'} (kode transaksi ${trxCode || '?'}: ${bucket}) dikecualikan dan tidak mengurangi PPN keluaran dipungut sendiri.`,
        );
      }
    }
  }

  let vatInCreditable = 0n;
  let vatInNonCreditable = 0n;
  for (const xml of input.inputInvoicesXml ?? []) {
    const batch = parseTaxInvoiceXml(xml);
    for (const inv of batch.invoices) {
      const nonCreditable = NON_CREDITABLE_INPUT_TRX_CODES.has(inv.transactionCode.trim());
      for (const item of inv.items) {
        const vat = parseDecimalToCents(item.vat, 'input.vat');
        if (nonCreditable) {
          vatInNonCreditable += vat;
        } else {
          vatInCreditable += vat;
        }
      }
    }
  }

  for (const entry of input.manualInputEntries ?? []) {
    const vat = parseDecimalToCents(entry.vat, 'manualInput.vat');
    const trxCode = (entry.trxCode ?? '').trim();
    const nonCreditable =
      entry.creditable === false ||
      (entry.creditable === undefined && NON_CREDITABLE_INPUT_TRX_CODES.has(trxCode));
    if (nonCreditable) {
      vatInNonCreditable += vat;
    } else {
      vatInCreditable += vat;
    }
  }

  let inReturnsVat = 0n;
  for (const xml of input.inputReturnsXml ?? []) {
    const batch = parseReturXml(xml);
    for (const ret of batch.returns) {
      const retVat = extractReturVatCents(ret, 'inputReturn');
      const trxCode = ret.invoiceNumber.trim().slice(0, 2);
      if (NON_CREDITABLE_INPUT_TRX_CODES.has(trxCode)) {
        vatInNonCreditable = vatInNonCreditable > retVat ? vatInNonCreditable - retVat : 0n;
      } else {
        inReturnsVat += retVat;
      }
    }
  }

  const priorComp = parseDecimalToCents(input.priorPeriodCompensation ?? 0, 'priorPeriodCompensation');
  const prepayments = parseDecimalToCents(input.taxPrepayments ?? 0, 'taxPrepayments');

  const netVatOutput = vatOutSelf - outReturnsVat;
  const netVatInput = vatInCreditable - inReturnsVat;
  const vatBalance = netVatOutput - netVatInput - priorComp - prepayments;

  const status: SptPpnReconciliationResult['status'] =
    vatBalance > 0n ? 'kurang_bayar' : vatBalance < 0n ? 'lebih_bayar' : 'nihil';

  const byTrxCode: TrxBucketSummary[] = [...trxBuckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([trxCode, v]) => ({
      trxCode,
      invoiceCount: v.count,
      taxBase: centsToXmlString(v.taxBase),
      vat: centsToXmlString(v.vat),
      stlg: centsToXmlString(v.stlg),
      bucket: v.bucket,
    }));

  return {
    vatOutputSelfCollected: centsToXmlString(vatOutSelf),
    vatOutputCollector: centsToXmlString(vatOutCollector),
    vatOutputNotCollected: centsToXmlString(vatOutNotCollected),
    vatOutputExempt: centsToXmlString(vatOutExempt),
    outputReturnsVat: centsToXmlString(outReturnsVat),
    netVatOutput: centsToXmlString(netVatOutput),
    vatInputCreditable: centsToXmlString(vatInCreditable),
    vatInputNonCreditable: centsToXmlString(vatInNonCreditable),
    inputReturnsVat: centsToXmlString(inReturnsVat),
    netVatInput: centsToXmlString(netVatInput),
    priorPeriodCompensation: centsToXmlString(priorComp),
    taxPrepayments: centsToXmlString(prepayments),
    vatBalance: centsToXmlString(vatBalance),
    status,
    totalStlgOutput: centsToXmlString(stlgOutTotal),
    byTrxCode,
    warnings,
  };
}
