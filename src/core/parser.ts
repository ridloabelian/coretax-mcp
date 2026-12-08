import { parseBpa1Xml, validateBpa1Batch } from './bpa1.js';
import { parseBpnrBulkXml, validateBpnrBatch } from './bpnr.js';
import { parseBpuBulkXml, validateBpuBatch } from './bupot-unifikasi.js';
import { parseTaxInvoiceXml, validateTaxInvoiceBatch } from './faktur.js';
import { parseBp21Xml, parseBpmpXml, validateBp21Batch, validateBpmpBatch } from './pph21.js';
import { parseReturXml, validateReturBatch } from './retur.js';
import type {
  Bp21Batch,
  Bpa1Batch,
  BpmpBatch,
  BpnrBatch,
  BpuBatch,
  CoretaxDocumentType,
  ReturBatch,
  TaxInvoiceBatch,
  ValidationIssue,
} from './types.js';
import { parseXmlSafe } from './xml-utils.js';

export type ParsedAuditData =
  | { documentType: 'TaxInvoiceBulk'; data: TaxInvoiceBatch }
  | { documentType: 'InputTaxInvoiceReturn'; data: ReturBatch }
  | { documentType: 'BpuBulk'; data: BpuBatch }
  | { documentType: 'BpnrBulk'; data: BpnrBatch }
  | { documentType: 'MmPayrollBulk'; data: BpmpBatch }
  | { documentType: 'Bp21Bulk'; data: Bp21Batch }
  | { documentType: 'A1Bulk'; data: Bpa1Batch };

export type ParsedAuditResult = ParsedAuditData & {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  summary: Record<string, unknown>;
};

export function detectCoretaxDocumentType(xml: string): CoretaxDocumentType {
  const parsed = parseXmlSafe(xml);
  const candidates: CoretaxDocumentType[] = [
    'TaxInvoiceBulk',
    'InputTaxInvoiceReturn',
    'BpuBulk',
    'BpnrBulk',
    'MmPayrollBulk',
    'Bp21Bulk',
    'A1Bulk',
  ];
  for (const c of candidates) {
    if (c in parsed) {
      return c;
    }
  }
  const foundKeys = Object.keys(parsed).filter((k) => !k.startsWith('?'));
  throw new Error(
    `Root element XML Coretax tidak dikenali (${foundKeys.join(', ') || 'none'}). Didukung: ${candidates.join(', ')}.`,
  );
}

export function parseAndAuditCoretaxXml(xml: string): ParsedAuditResult {
  const documentType = detectCoretaxDocumentType(xml);

  if (documentType === 'TaxInvoiceBulk') {
    const data = parseTaxInvoiceXml(xml);
    const val = validateTaxInvoiceBatch(data);
    const totalItems = data.invoices.reduce((sum, inv) => sum + inv.items.length, 0);
    return {
      documentType,
      valid: val.valid,
      errors: val.errors,
      warnings: val.warnings,
      summary: {
        sellerTin: data.sellerTin,
        invoiceCount: data.invoices.length,
        itemCount: totalItems,
        transactionCodes: [...new Set(data.invoices.map((i) => i.transactionCode))],
      },
      data,
    };
  }

  if (documentType === 'InputTaxInvoiceReturn') {
    const data = parseReturXml(xml);
    const val = validateReturBatch(data);
    return {
      documentType,
      valid: val.valid,
      errors: val.errors,
      warnings: val.warnings,
      summary: {
        buyerTin: data.buyerTin,
        returnCount: data.returns.length,
      },
      data,
    };
  }

  if (documentType === 'BpuBulk') {
    const data = parseBpuBulkXml(xml);
    const val = validateBpuBatch(data);
    return {
      documentType,
      valid: val.valid,
      errors: val.errors,
      warnings: val.warnings,
      summary: {
        tin: data.tin,
        slipCount: data.slips.length,
        taxObjectCodes: [...new Set(data.slips.map((s) => s.taxObjectCode))],
      },
      data,
    };
  }

  if (documentType === 'BpnrBulk') {
    const data = parseBpnrBulkXml(xml);
    const val = validateBpnrBatch(data);
    return {
      documentType,
      valid: val.valid,
      errors: val.errors,
      warnings: val.warnings,
      summary: {
        tin: data.tin,
        slipCount: data.slips.length,
        countries: [...new Set(data.slips.map((s) => s.counterpartCountry))],
      },
      data,
    };
  }

  if (documentType === 'MmPayrollBulk') {
    const data = parseBpmpXml(xml);
    const val = validateBpmpBatch(data);
    return {
      documentType,
      valid: val.valid,
      errors: val.errors,
      warnings: val.warnings,
      summary: {
        tin: data.tin,
        slipCount: data.slips.length,
      },
      data,
    };
  }

  if (documentType === 'A1Bulk') {
    const data = parseBpa1Xml(xml);
    const val = validateBpa1Batch(data);
    return {
      documentType,
      valid: val.valid,
      errors: val.errors,
      warnings: val.warnings,
      summary: {
        tin: data.tin,
        slipCount: data.slips.length,
      },
      data,
    };
  }

  const data = parseBp21Xml(xml);
  const val = validateBp21Batch(data);
  return {
    documentType,
    valid: val.valid,
    errors: val.errors,
    warnings: val.warnings,
    summary: {
      tin: data.tin,
      slipCount: data.slips.length,
    },
    data,
  };
}
