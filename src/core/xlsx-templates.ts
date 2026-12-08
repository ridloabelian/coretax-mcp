import { buildBpuBulkXml, parseBpuBulkXml } from './bupot-unifikasi.js';
import {
  buildTaxInvoiceXml,
  parseTaxInvoiceXml,
  validateTaxInvoiceBatch,
} from './faktur.js';
import {
  isValidDmyDashDate,
  isValidIsoDate,
  toIsoDateFromDmySlash,
} from './identifiers.js';
import {
  buildBp21Xml,
  buildBpmpXml,
  parseBp21Xml,
  parseBpmpXml,
} from './pph21.js';
import {
  buildReturXml,
  parseReturXml,
  validateReturBatch,
} from './retur.js';
import type {
  Bp21Batch,
  Bp21Entry,
  Bpa1Batch,
  Bpa1Entry,
  BpmpBatch,
  BpmpEntry,
  BpnrBatch,
  BpnrEntry,
  BpuBatch,
  BpuEntry,
  CoretaxDocumentType,
  DecimalInput,
  ReturBatch,
  ReturDocument,
  ReturItemRow,
  TaxInvoice,
  TaxInvoiceBatch,
  TaxInvoiceItem,
  ValidationIssue,
} from './types.js';
import { readXlsxBuffer, writeXlsxBuffer, type XlsxSheetInput } from './xlsx.js';
import { parseXmlSafe } from './xml-utils.js';

export interface ConvertXlsxToXmlOptions {
  documentType?: 'auto' | CoretaxDocumentType;
  tin?: string;
}

export interface ConvertXlsxToXmlResult {
  documentType: CoretaxDocumentType;
  xml: string;
  recordCount: number;
  warnings: ValidationIssue[];
}

export interface ConvertXmlToXlsxResult {
  documentType: CoretaxDocumentType;
  buffer: Buffer;
  sheetNames: string[];
  rowCount: number;
}

interface Bpa1ModuleShape {
  buildBpa1Xml: (
    batch: Bpa1Batch,
  ) => string | { xml: string; count?: number; warnings?: ValidationIssue[] };
  parseBpa1Xml: (xml: string) => Bpa1Batch;
}

interface BpnrModuleShape {
  buildBpnrBulkXml: (
    batch: BpnrBatch,
  ) => string | { xml: string; count?: number; warnings?: ValidationIssue[] };
  parseBpnrBulkXml: (xml: string) => BpnrBatch;
}

interface ExtractedTable {
  tinFromSheet: string;
  headers: string[];
  rows: string[][];
}

const TIN_LABEL_KEYS = new Set([
  'npwppenjual',
  'npwppemotong',
  'npwppembeli',
  'npwppembuatretur',
  'npwpnikpemotong',
  'npwpnikpenjual',
  'npwppemungut',
  'npwp',
  'tin',
  'sellertin',
  'buyertin',
]);

function normalizeHeaderKey(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function findSheet(
  sheets: Record<string, string[][]>,
  ...candidates: string[]
): { name: string; rows: string[][] } | null {
  const entries = Object.entries(sheets);
  for (const cand of candidates) {
    if (cand in sheets) {
      return { name: cand, rows: sheets[cand]! };
    }
    const lower = cand.toLowerCase();
    for (const [name, rows] of entries) {
      if (name.trim().toLowerCase() === lower) {
        return { name, rows };
      }
    }
  }
  return null;
}

function extractTemplateTable(rawRows: string[][], allowMetadataRow = true): ExtractedTable {
  let idx = 0;
  while (idx < rawRows.length && rawRows[idx]!.every((c) => c.trim() === '')) {
    idx += 1;
  }

  let tinFromSheet = '';
  if (allowMetadataRow && idx < rawRows.length) {
    const firstRow = rawRows[idx]!;
    const nonEmpty = firstRow.map((c) => c.trim()).filter((c) => c !== '');
    if (nonEmpty.length >= 1 && nonEmpty.length <= 4) {
      const labelKey = normalizeHeaderKey(nonEmpty[0]!);
      if (TIN_LABEL_KEYS.has(labelKey)) {
        const candidateTin = nonEmpty.slice(1).find((cell) => cell !== ':') ?? '';
        tinFromSheet = candidateTin.replace(/['"\s]/g, '');
        idx += 1;
      }
    }
  }

  while (idx < rawRows.length && rawRows[idx]!.every((c) => c.trim() === '')) {
    idx += 1;
  }

  if (idx >= rawRows.length) {
    return { tinFromSheet, headers: [], rows: [] };
  }

  const headers = rawRows[idx]!.map(normalizeHeaderKey);
  idx += 1;

  const rows: string[][] = [];
  for (; idx < rawRows.length; idx += 1) {
    const row = rawRows[idx]!;
    if (row.every((c) => c.trim() === '')) continue;

    const nonEmpty = row.map((c) => c.trim()).filter((c) => c !== '');
    const firstCol = (row[0] ?? '').trim().toUpperCase();
    if (
      firstCol === 'END' ||
      (nonEmpty.length === 1 && nonEmpty[0]!.toUpperCase() === 'END')
    ) {
      break;
    }

    rows.push(row);
  }

  return { tinFromSheet, headers, rows };
}

function getCell(row: string[], headers: string[], ...aliases: string[]): string {
  for (const alias of aliases) {
    const key = normalizeHeaderKey(alias);
    const colIdx = headers.indexOf(key);
    if (colIdx !== -1 && colIdx < row.length) {
      return (row[colIdx] ?? '').trim();
    }
  }
  return '';
}

function nullableCell(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function parseBoolCell(value: string): boolean {
  const norm = value.trim().toLowerCase();
  return norm === 'true' || norm === '1' || norm === 'ya' || norm === 'yes';
}

function parseIntField(raw: string, fieldLabel: string): number {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`${fieldLabel}: nilai "${raw}" harus berupa bilangan bulat.`);
  }
  return Number(trimmed);
}

function normalizeExcelIsoDate(raw: string, rowLabel: string): string {
  const val = raw.trim();
  if (isValidIsoDate(val)) return val;
  const isoFromDmy = toIsoDateFromDmySlash(val);
  if (isoFromDmy) return isoFromDmy;
  throw new Error(
    `${rowLabel}: tanggal "${val}" ditolak. Gunakan YYYY-MM-DD, DD/MM/YYYY dua digit, atau sel tanggal Excel yang valid (bukan format US M/D/YYYY).`,
  );
}

function normalizeExcelReturnDate(raw: string, rowLabel: string): string {
  const val = raw.trim();
  if (isValidIsoDate(val)) return val;
  if (isValidDmyDashDate(val)) return val;
  const isoFromDmy = toIsoDateFromDmySlash(val);
  if (isoFromDmy) return isoFromDmy;
  throw new Error(
    `${rowLabel}: tanggal retur "${val}" ditolak. Gunakan DD-MM-YYYY, YYYY-MM-DD, atau DD/MM/YYYY dua digit.`,
  );
}

function hasAnyHeader(headers: Set<string>, ...aliases: string[]): boolean {
  return aliases.some((a) => headers.has(normalizeHeaderKey(a)));
}

function classifySingleSheetType(headers: string[], sheetName: string): CoretaxDocumentType {
  const h = new Set(headers.filter(Boolean));

  if (
    hasAnyHeader(
      h,
      'Masa Pajak Awal',
      'TaxPeriodMonthStart',
      'Bulan Awal',
      'Gaji/Pensiun/THT/JHT',
      'SalaryPensionJhtTht',
      'PPh 21 Dipotong',
      'Article21IncomeTax',
      'WorkForSecondEmployer',
      'StatusOfWithholding',
    )
  ) {
    return 'A1Bulk';
  }

  if (
    hasAnyHeader(
      h,
      'Negara Penerima',
      'Negara',
      'CounterpartCountry',
      'Alamat Penerima',
      'CounterpartAddress',
      'Nomor KITAS',
      'CounterpartKitas',
      'CounterpartReceiptNumber',
      'Nomor Tanda Terima/SKD',
      'TIN Penerima (Non-Residen)',
      'Kota Kelahiran',
      'Perkiraan Penghasilan Neto (%)',
      'GrossIncome',
    )
  ) {
    return 'BpnrBulk';
  }

  if (
    hasAnyHeader(h, 'Deemed', 'Persentase DPP', 'DPP (%)', 'DPP (%) / Deemed') &&
    hasAnyHeader(h, 'Status PTKP', 'PTKP', 'StatusTaxExemption', 'TaxExemptOpt', 'PtkpStatus')
  ) {
    return 'Bp21Bulk';
  }

  if (
    hasAnyHeader(h, 'Jabatan', 'Posisi', 'Position', 'CounterpartPosition') &&
    hasAnyHeader(h, 'Status PTKP', 'PTKP', 'StatusTaxExemption', 'TaxExemptOpt', 'PtkpStatus')
  ) {
    return 'MmPayrollBulk';
  }

  if (
    hasAnyHeader(h, 'Kode Objek Pajak', 'TaxObjectCode', 'KOP') &&
    hasAnyHeader(h, 'DPP', 'Dasar Pengenaan Pajak', 'TaxBase') &&
    hasAnyHeader(h, 'Jenis Dok. Referensi', 'Jenis Dokumen Referensi', 'Jenis Dokumen', 'Document')
  ) {
    return 'BpuBulk';
  }

  throw new Error(
    `Tidak dapat mengenali jenis dokumen Coretax dari header sheet "${sheetName}". Sertakan parameter documentType secara eksplisit.`,
  );
}

function detectXlsxDocumentType(sheets: Record<string, string[][]>): CoretaxDocumentType {
  const faktur = findSheet(sheets, 'Faktur');
  const detailFaktur = findSheet(sheets, 'DetailFaktur');
  if (faktur && detailFaktur) return 'TaxInvoiceBulk';
  if (faktur && !detailFaktur) {
    throw new Error('Sheet "Faktur" ditemukan, namun sheet "DetailFaktur" tidak ada.');
  }

  const retur = findSheet(sheets, 'Retur');
  const detailRetur = findSheet(sheets, 'DetailRetur');
  if (retur && detailRetur) return 'InputTaxInvoiceReturn';
  if (retur && !detailRetur) {
    throw new Error('Sheet "Retur" ditemukan, namun sheet "DetailRetur" tidak ada.');
  }

  if (findSheet(sheets, 'BPPU', 'BPU')) return 'BpuBulk';
  if (findSheet(sheets, 'BPNR')) return 'BpnrBulk';
  if (findSheet(sheets, 'BPMP', 'MmPayroll')) return 'MmPayrollBulk';
  if (findSheet(sheets, 'BP21')) return 'Bp21Bulk';
  if (findSheet(sheets, 'BPA1', 'A1')) return 'A1Bulk';

  const dataSheet =
    findSheet(sheets, 'DATA') ??
    Object.entries(sheets)
      .map(([name, rows]) => ({ name, rows }))
      .find((s) => !['ref', 'referensi', 'petunjuk', 'readme'].includes(s.name.trim().toLowerCase()));

  if (!dataSheet) {
    throw new Error('Workbook XLSX tidak memiliki sheet data yang dapat dikenali.');
  }

  const table = extractTemplateTable(dataSheet.rows);
  return classifySingleSheetType(table.headers, dataSheet.name);
}

function resolveTin(explicitTin: string | undefined, tinFromSheet: string, label: string): string {
  const tin = explicitTin?.trim() || tinFromSheet.trim();
  if (!tin) {
    throw new Error(`${label} tidak ditemukan pada baris pertama sheet dan opsi tin tidak diberikan.`);
  }
  return tin;
}

function findPrimarySingleSheet(
  sheets: Record<string, string[][]>,
  ...preferredNames: string[]
): { name: string; rows: string[][] } {
  const found = findSheet(sheets, ...preferredNames, 'DATA');
  if (found) return found;
  const fallback = Object.entries(sheets)
    .map(([name, rows]) => ({ name, rows }))
    .find((s) => !['ref', 'referensi', 'petunjuk', 'readme'].includes(s.name.trim().toLowerCase()));
  if (!fallback) {
    throw new Error(`Sheet data (${preferredNames.join('/')}) tidak ditemukan di workbook XLSX.`);
  }
  return fallback;
}

function toExcelDecimalCell(value: DecimalInput | undefined, fallback = '0'): string | number {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return fallback;
    return value;
  }
  const trimmed = value.trim();
  if (trimmed === '') return fallback;
  if (/^\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (
      Number.isFinite(num) &&
      Number.isSafeInteger(Math.round(num * 100)) &&
      !/[eE]/.test(String(num))
    ) {
      return num;
    }
  }
  return trimmed;
}

function detectCoretaxXmlTypeAll(xml: string): CoretaxDocumentType {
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
  for (const cand of candidates) {
    if (cand in parsed) return cand;
  }
  const foundKeys = Object.keys(parsed).filter((k) => !k.startsWith('?'));
  throw new Error(
    `Root element XML Coretax tidak dikenali (${foundKeys.join(', ') || 'none'}). Didukung: ${candidates.join(', ')}.`,
  );
}

export async function convertDjpXlsxToCoretaxXml(
  buffer: Buffer,
  options?: ConvertXlsxToXmlOptions,
): Promise<ConvertXlsxToXmlResult> {
  const sheets = readXlsxBuffer(buffer);
  const requested = options?.documentType ?? 'auto';
  const documentType =
    requested === 'auto' ? detectXlsxDocumentType(sheets) : requested;

  if (documentType === 'TaxInvoiceBulk') {
    const fakturSheet = findSheet(sheets, 'Faktur');
    const detailSheet = findSheet(sheets, 'DetailFaktur');
    if (!fakturSheet || !detailSheet) {
      throw new Error('Templat TaxInvoiceBulk wajib memiliki sheet "Faktur" dan "DetailFaktur".');
    }

    const fTable = extractTemplateTable(fakturSheet.rows, true);
    const dTable = extractTemplateTable(detailSheet.rows, false);
    const sellerTin = resolveTin(options?.tin, fTable.tinFromSheet, 'NPWP Penjual');

    if (fTable.headers.length === 0 || fTable.rows.length === 0) {
      throw new Error('Sheet "Faktur" harus memiliki header kolom dan minimal satu baris faktur.');
    }
    if (dTable.headers.length === 0 || dTable.rows.length === 0) {
      throw new Error('Sheet "DetailFaktur" harus memiliki header kolom dan minimal satu baris barang/jasa.');
    }

    const itemsByRow = new Map<string, TaxInvoiceItem[]>();
    dTable.rows.forEach((r, idx) => {
      const rowKey =
        getCell(r, dTable.headers, 'Baris', 'Row', 'NoFaktur', 'InvoiceRow') || String(idx + 1);
      const item: TaxInvoiceItem = {
        kind: (getCell(r, dTable.headers, 'Barang/Jasa', 'Opt', 'Kind') || 'A') as 'A' | 'B',
        code: getCell(r, dTable.headers, 'Kode Barang Jasa', 'Code') || '000000',
        name: getCell(r, dTable.headers, 'Nama Barang/Jasa', 'Name'),
        unit: getCell(r, dTable.headers, 'Nama Satuan Ukur', 'Satuan Ukur', 'Unit'),
        price: getCell(r, dTable.headers, 'Harga Satuan', 'Price'),
        quantity: getCell(r, dTable.headers, 'Jumlah Barang Jasa', 'Qty', 'Quantity'),
        totalDiscount: getCell(r, dTable.headers, 'Total Diskon', 'TotalDiscount') || '0',
        taxBase: getCell(r, dTable.headers, 'DPP', 'TaxBase'),
        otherTaxBase: getCell(r, dTable.headers, 'DPP Nilai Lain', 'OtherTaxBase'),
        vatRate: getCell(r, dTable.headers, 'Tarif PPN', 'VATRate'),
        vat: getCell(r, dTable.headers, 'PPN', 'VAT'),
        stlgRate: getCell(r, dTable.headers, 'Tarif PPnBM', 'STLGRate') || '0',
        stlg: getCell(r, dTable.headers, 'PPnBM', 'STLG') || '0',
      };
      const arr = itemsByRow.get(rowKey) ?? [];
      arr.push(item);
      itemsByRow.set(rowKey, arr);
    });

    const matchedKeys = new Set<string>();
    const invoices: TaxInvoice[] = fTable.rows.map((r, idx) => {
      const rowKey =
        getCell(r, fTable.headers, 'Baris', 'Row', 'NoFaktur', 'InvoiceRow') || String(idx + 1);
      matchedKeys.add(rowKey);
      const rawDate = getCell(r, fTable.headers, 'Tanggal Faktur', 'TaxInvoiceDate', 'Date');
      return {
        date: normalizeExcelIsoDate(rawDate, `Faktur baris ${idx + 1}`),
        type: (getCell(r, fTable.headers, 'Jenis Faktur', 'TaxInvoiceOpt', 'Type') || 'Normal') as 'Normal',
        transactionCode: getCell(r, fTable.headers, 'Kode Transaksi', 'TrxCode', 'TransactionCode'),
        additionalInfo: getCell(r, fTable.headers, 'Keterangan Tambahan', 'AddInfo', 'AdditionalInfo'),
        supportingDocument: getCell(r, fTable.headers, 'Dokumen Pendukung', 'CustomDoc', 'SupportingDocument'),
        supportingDocumentPeriod: getCell(
          r,
          fTable.headers,
          'Period Dok Pendukung',
          'Periode Dok Pendukung',
          'CustomDocMonthYear',
          'SupportingDocumentPeriod',
        ),
        reference: getCell(r, fTable.headers, 'Referensi', 'RefDesc', 'Reference'),
        facilityStamp: getCell(r, fTable.headers, 'Cap Fasilitas', 'FacilityStamp'),
        sellerIdTku: getCell(r, fTable.headers, 'ID TKU Penjual', 'SellerIDTKU'),
        buyerTin: getCell(r, fTable.headers, 'NPWP/NIK Pembeli', 'NPWP Pembeli', 'BuyerTin', 'BuyerTIN'),
        buyerIdType: getCell(
          r,
          fTable.headers,
          'Jenis ID Pembeli',
          'BuyerDocument',
          'BuyerIdType',
        ) as TaxInvoice['buyerIdType'],
        buyerCountry: getCell(r, fTable.headers, 'Negara Pembeli', 'BuyerCountry'),
        buyerDocumentNumber: getCell(r, fTable.headers, 'Nomor Dokumen Pembeli', 'BuyerDocumentNumber'),
        buyerName: getCell(r, fTable.headers, 'Nama Pembeli', 'BuyerName'),
        buyerAddress: getCell(r, fTable.headers, 'Alamat Pembeli', 'BuyerAdress', 'BuyerAddress'),
        buyerEmail: getCell(r, fTable.headers, 'Email Pembeli', 'BuyerEmail'),
        buyerIdTku: getCell(r, fTable.headers, 'ID TKU Pembeli', 'BuyerIDTKU'),
        items: itemsByRow.get(rowKey) ?? [],
      };
    });

    for (const key of itemsByRow.keys()) {
      if (!matchedKeys.has(key)) {
        throw new Error(`DetailFaktur merujuk Baris "${key}" yang tidak ada pada sheet Faktur.`);
      }
    }

    const batch: TaxInvoiceBatch = { sellerTin, invoices };
    const xml = buildTaxInvoiceXml(batch);
    const val = validateTaxInvoiceBatch(batch);
    return {
      documentType,
      xml,
      recordCount: batch.invoices.length,
      warnings: val.warnings,
    };
  }

  if (documentType === 'InputTaxInvoiceReturn') {
    const returSheet = findSheet(sheets, 'Retur');
    const detailSheet = findSheet(sheets, 'DetailRetur');
    if (!returSheet || !detailSheet) {
      throw new Error('Templat InputTaxInvoiceReturn wajib memiliki sheet "Retur" dan "DetailRetur".');
    }

    const rTable = extractTemplateTable(returSheet.rows, true);
    const dTable = extractTemplateTable(detailSheet.rows, false);
    const buyerTin = resolveTin(options?.tin, rTable.tinFromSheet, 'NPWP Pembeli');

    if (rTable.headers.length === 0 || rTable.rows.length === 0) {
      throw new Error('Sheet "Retur" harus memiliki header kolom dan minimal satu baris retur.');
    }
    if (dTable.headers.length === 0 || dTable.rows.length === 0) {
      throw new Error('Sheet "DetailRetur" harus memiliki header kolom dan minimal satu baris barang/jasa retur.');
    }

    const rowsByKey = new Map<string, ReturItemRow[]>();
    dTable.rows.forEach((r, idx) => {
      const rowKey =
        getCell(r, dTable.headers, 'Baris', 'Row', 'NoRetur', 'ReturnRow') || String(idx + 1);
      const retTaxBase = getCell(r, dTable.headers, 'DPP Retur', 'ReturnTaxBase');
      const retOther = getCell(r, dTable.headers, 'DPP Nilai Lain Retur', 'ReturnOtherTaxBase');
      const retVat = getCell(r, dTable.headers, 'PPN Retur', 'ReturnVAT');
      const retStlg = getCell(r, dTable.headers, 'PPnBM Retur', 'ReturnSTLG');

      const item: ReturItemRow = {
        type: (getCell(r, dTable.headers, 'Barang/Jasa', 'Tipe', 'Type', 'Opt', 'Kind') || 'A') as 'A' | 'B',
        name: getCell(r, dTable.headers, 'Nama Barang/Jasa', 'Nama', 'Name'),
        code: getCell(r, dTable.headers, 'Kode Barang Jasa', 'Kode', 'Code') || '000000',
        quantity: getCell(r, dTable.headers, 'Jumlah Barang Asal', 'Jumlah Asal', 'Quantity', 'Qty'),
        unit: getCell(r, dTable.headers, 'Satuan Ukur', 'Nama Satuan Ukur', 'Unit'),
        unitPrice: getCell(r, dTable.headers, 'Harga Satuan', 'UnitPrice', 'Price'),
        stlgRate: getCell(r, dTable.headers, 'Tarif PPnBM', 'STLGRate') || '0',
        returnQuantity: getCell(r, dTable.headers, 'Jumlah Retur', 'ReturnQuantity', 'ReturnQty'),
        returnDiscount: getCell(r, dTable.headers, 'Diskon Retur', 'ReturnDiscount') || '0',
        useOtherTaxBase: parseBoolCell(
          getCell(
            r,
            dTable.headers,
            'Gunakan DPP Nilai Lain',
            'DPP Nilai Lain Check',
            'ReturnOtherTaxBaseCheck',
            'UseOtherTaxBase',
          ),
        ),
        ...(retTaxBase !== '' ? { returnTaxBase: retTaxBase } : {}),
        ...(retOther !== '' ? { returnOtherTaxBase: retOther } : {}),
        ...(retVat !== '' ? { returnVat: retVat } : {}),
        ...(retStlg !== '' ? { returnStlg: retStlg } : {}),
      };
      const arr = rowsByKey.get(rowKey) ?? [];
      arr.push(item);
      rowsByKey.set(rowKey, arr);
    });

    const matchedKeys = new Set<string>();
    const returns: ReturDocument[] = rTable.rows.map((r, idx) => {
      const rowKey =
        getCell(r, rTable.headers, 'Baris', 'Row', 'NoRetur', 'ReturnRow') || String(idx + 1);
      matchedKeys.add(rowKey);
      const rawDate = getCell(r, rTable.headers, 'Tanggal Retur', 'ReturnDate');
      const headTaxBase = getCell(r, rTable.headers, 'DPP Retur', 'ReturnTaxBase');
      const headOther = getCell(r, rTable.headers, 'DPP Nilai Lain Retur', 'ReturnOtherTaxBase');
      const headVat = getCell(r, rTable.headers, 'PPN Retur', 'ReturnVAT');
      const headStlg = getCell(r, rTable.headers, 'PPnBM Retur', 'ReturnSTLG');

      return {
        invoiceNumber: getCell(
          r,
          rTable.headers,
          'Nomor Faktur Pajak',
          'Nomor Faktur',
          'InvoiceNumber',
          'NoFaktur',
        ),
        sellerTin: getCell(r, rTable.headers, 'NPWP Penjual', 'SellerTIN', 'SellerTin'),
        returnDate: normalizeExcelReturnDate(rawDate, `Retur baris ${idx + 1}`),
        ...(headTaxBase !== '' ? { returnTaxBase: headTaxBase } : {}),
        ...(headOther !== '' ? { returnOtherTaxBase: headOther } : {}),
        ...(headVat !== '' ? { returnVat: headVat } : {}),
        ...(headStlg !== '' ? { returnStlg: headStlg } : {}),
        rows: rowsByKey.get(rowKey) ?? [],
      };
    });

    for (const key of rowsByKey.keys()) {
      if (!matchedKeys.has(key)) {
        throw new Error(`DetailRetur merujuk Baris "${key}" yang tidak ada pada sheet Retur.`);
      }
    }

    const batch: ReturBatch = { buyerTin, returns };
    const xml = buildReturXml(batch);
    const val = validateReturBatch(batch);
    return {
      documentType,
      xml,
      recordCount: batch.returns.length,
      warnings: val.warnings,
    };
  }

  if (documentType === 'BpuBulk') {
    const sheet = findPrimarySingleSheet(sheets, 'BPPU', 'BPU');
    const table = extractTemplateTable(sheet.rows, true);
    const tin = resolveTin(options?.tin, table.tinFromSheet, 'NPWP Pemotong');
    if (table.headers.length === 0 || table.rows.length === 0) {
      throw new Error(`Sheet "${sheet.name}" harus memiliki header kolom dan minimal satu bukti potong BPPU.`);
    }

    const slips: BpuEntry[] = table.rows.map((r, idx) => ({
      taxPeriodMonth: parseIntField(
        getCell(r, table.headers, 'Masa Pajak', 'TaxPeriodMonth', 'Bulan', 'Month'),
        `BPPU baris ${idx + 1} Masa Pajak`,
      ),
      taxPeriodYear: parseIntField(
        getCell(r, table.headers, 'Tahun Pajak', 'TaxPeriodYear', 'Tahun', 'Year'),
        `BPPU baris ${idx + 1} Tahun Pajak`,
      ),
      counterpartTin: getCell(
        r,
        table.headers,
        'NPWP/NIK Penerima Penghasilan',
        'NPWP/NIK Penerima',
        'NPWP Penerima',
        'NPWP/NIK Lawan Transaksi',
        'CounterpartTin',
        'CounterpartTIN',
      ),
      recipientIdTku: getCell(
        r,
        table.headers,
        'ID TKU Penerima Penghasilan',
        'ID TKU Penerima',
        'RecipientIDTKU',
        'IDPlaceOfBusinessActivityOfIncomeRecipient',
      ),
      taxCertificate:
        getCell(r, table.headers, 'Fasilitas Pajak', 'Fasilitas', 'Sertifikat Pajak', 'TaxCertificate') ||
        'N/A',
      taxObjectCode: getCell(r, table.headers, 'Kode Objek Pajak', 'TaxObjectCode', 'KOP'),
      taxBase: getCell(r, table.headers, 'DPP', 'Dasar Pengenaan Pajak', 'TaxBase'),
      rate: getCell(r, table.headers, 'Tarif', 'Tarif (%)', 'Rate'),
      document: getCell(
        r,
        table.headers,
        'Jenis Dok. Referensi',
        'Jenis Dokumen Referensi',
        'Jenis Dokumen',
        'Document',
      ),
      documentNumber: getCell(
        r,
        table.headers,
        'Nomor Dok. Referensi',
        'Nomor Dokumen Referensi',
        'Nomor Dokumen',
        'DocumentNumber',
      ),
      documentDate: normalizeExcelIsoDate(
        getCell(
          r,
          table.headers,
          'Tanggal Dok. Referensi',
          'Tanggal Dokumen Referensi',
          'Tanggal Dokumen',
          'DocumentDate',
        ),
        `BPPU baris ${idx + 1} Tanggal Dokumen`,
      ),
      withholderIdTku: getCell(
        r,
        table.headers,
        'ID TKU Pemotong',
        'WithholderIDTKU',
        'IDPlaceOfBusinessActivity',
      ),
      govTreasurerOpt: (getCell(
        r,
        table.headers,
        'Opsi Pembayaran (Bendahara)',
        'Opsi Bendahara',
        'GovTreasurerOpt',
      ) || 'N/A') as BpuEntry['govTreasurerOpt'],
      sp2dNumber: nullableCell(getCell(r, table.headers, 'Nomor SP2D', 'SP2DNumber', 'No SP2D')),
      withholdingDate: normalizeExcelIsoDate(
        getCell(r, table.headers, 'Tanggal Pemotongan', 'WithholdingDate'),
        `BPPU baris ${idx + 1} Tanggal Pemotongan`,
      ),
    }));

    const batch: BpuBatch = { tin, slips };
    const out = buildBpuBulkXml(batch);
    return {
      documentType,
      xml: out.xml,
      recordCount: out.count,
      warnings: out.warnings,
    };
  }

  if (documentType === 'MmPayrollBulk') {
    const sheet = findPrimarySingleSheet(sheets, 'BPMP', 'MmPayroll');
    const table = extractTemplateTable(sheet.rows, true);
    const tin = resolveTin(options?.tin, table.tinFromSheet, 'NPWP Pemotong');
    if (table.headers.length === 0 || table.rows.length === 0) {
      throw new Error(`Sheet "${sheet.name}" harus memiliki header kolom dan minimal satu bukti potong BPMP.`);
    }

    const slips: BpmpEntry[] = table.rows.map((r, idx) => {
      const rateRaw = getCell(r, table.headers, 'Tarif', 'Tarif (%)', 'Rate');
      return {
        taxPeriodMonth: parseIntField(
          getCell(r, table.headers, 'Masa Pajak', 'TaxPeriodMonth', 'Bulan', 'Month'),
          `BPMP baris ${idx + 1} Masa Pajak`,
        ),
        taxPeriodYear: parseIntField(
          getCell(r, table.headers, 'Tahun Pajak', 'TaxPeriodYear', 'Tahun', 'Year'),
          `BPMP baris ${idx + 1} Tahun Pajak`,
        ),
        counterpartOpt: (getCell(
          r,
          table.headers,
          'Status Pegawai (Resident/Foreign)',
          'Status Pegawai',
          'Status Penduduk',
          'CounterpartOpt',
        ) || 'Resident') as 'Resident' | 'Foreign',
        counterpartPassport: nullableCell(
          getCell(r, table.headers, 'Nomor Paspor', 'Paspor', 'CounterpartPassport'),
        ),
        counterpartTin: getCell(
          r,
          table.headers,
          'NPWP/NIK Pegawai',
          'NIK/NPWP Pegawai',
          'NPWP/NIK Penerima',
          'CounterpartTin',
          'CounterpartTIN',
        ),
        ptkpStatus: getCell(
          r,
          table.headers,
          'Status PTKP',
          'PTKP',
          'StatusTaxExemption',
          'PtkpStatus',
        ),
        position: getCell(r, table.headers, 'Jabatan', 'Posisi', 'Position'),
        taxCertificate:
          getCell(r, table.headers, 'Fasilitas Pajak', 'Fasilitas', 'TaxCertificate') || 'N/A',
        taxObjectCode:
          getCell(r, table.headers, 'Kode Objek Pajak', 'TaxObjectCode', 'KOP') || '21-100-01',
        gross: getCell(r, table.headers, 'Penghasilan Bruto', 'Bruto', 'Gross'),
        ...(rateRaw !== '' ? { rate: rateRaw } : {}),
        idTku: getCell(
          r,
          table.headers,
          'ID TKU Pemotong',
          'ID TKU',
          'IDTKU',
          'IDPlaceOfBusinessActivity',
        ),
        withholdingDate: normalizeExcelIsoDate(
          getCell(r, table.headers, 'Tanggal Pemotongan', 'WithholdingDate'),
          `BPMP baris ${idx + 1} Tanggal Pemotongan`,
        ),
      };
    });

    const autoCalculateTer = slips.some((s) => s.rate === undefined);
    const batch: BpmpBatch = { tin, autoCalculateTer, slips };
    const out = buildBpmpXml(batch);
    return {
      documentType,
      xml: out.xml,
      recordCount: out.count,
      warnings: out.warnings,
    };
  }

  if (documentType === 'Bp21Bulk') {
    const sheet = findPrimarySingleSheet(sheets, 'BP21');
    const table = extractTemplateTable(sheet.rows, true);
    const tin = resolveTin(options?.tin, table.tinFromSheet, 'NPWP Pemotong');
    if (table.headers.length === 0 || table.rows.length === 0) {
      throw new Error(`Sheet "${sheet.name}" harus memiliki header kolom dan minimal satu bukti potong BP21.`);
    }

    const slips: Bp21Entry[] = table.rows.map((r, idx) => ({
      taxPeriodMonth: parseIntField(
        getCell(r, table.headers, 'Masa Pajak', 'TaxPeriodMonth', 'Bulan', 'Month'),
        `BP21 baris ${idx + 1} Masa Pajak`,
      ),
      taxPeriodYear: parseIntField(
        getCell(r, table.headers, 'Tahun Pajak', 'TaxPeriodYear', 'Tahun', 'Year'),
        `BP21 baris ${idx + 1} Tahun Pajak`,
      ),
      counterpartTin: getCell(
        r,
        table.headers,
        'NPWP/NIK Penerima',
        'NPWP/NIK Penerima Penghasilan',
        'CounterpartTin',
        'CounterpartTIN',
      ),
      recipientIdTku: getCell(
        r,
        table.headers,
        'ID TKU Penerima',
        'ID TKU Penerima Penghasilan',
        'RecipientIDTKU',
        'IDPlaceOfBusinessActivityOfIncomeRecipient',
      ),
      ptkpStatus: getCell(
        r,
        table.headers,
        'Status PTKP',
        'PTKP',
        'StatusTaxExemption',
        'PtkpStatus',
      ),
      taxCertificate:
        getCell(r, table.headers, 'Fasilitas Pajak', 'Fasilitas', 'TaxCertificate') || 'N/A',
      taxObjectCode: getCell(r, table.headers, 'Kode Objek Pajak', 'TaxObjectCode', 'KOP'),
      gross: getCell(r, table.headers, 'Penghasilan Bruto', 'Bruto', 'Gross'),
      deemed:
        getCell(r, table.headers, 'DPP (%) / Deemed', 'Deemed', 'Persentase DPP', 'DPP (%)') || '50',
      rate: getCell(r, table.headers, 'Tarif', 'Tarif (%)', 'Rate'),
      document: getCell(
        r,
        table.headers,
        'Jenis Dok. Referensi',
        'Jenis Dokumen Referensi',
        'Jenis Dokumen',
        'Document',
      ),
      documentNumber: getCell(
        r,
        table.headers,
        'Nomor Dok. Referensi',
        'Nomor Dokumen Referensi',
        'Nomor Dokumen',
        'DocumentNumber',
      ),
      documentDate: normalizeExcelIsoDate(
        getCell(
          r,
          table.headers,
          'Tanggal Dok. Referensi',
          'Tanggal Dokumen Referensi',
          'Tanggal Dokumen',
          'DocumentDate',
        ),
        `BP21 baris ${idx + 1} Tanggal Dokumen`,
      ),
      withholderIdTku: getCell(
        r,
        table.headers,
        'ID TKU Pemotong',
        'WithholderIDTKU',
        'IDPlaceOfBusinessActivity',
      ),
      withholdingDate: normalizeExcelIsoDate(
        getCell(r, table.headers, 'Tanggal Pemotongan', 'WithholdingDate'),
        `BP21 baris ${idx + 1} Tanggal Pemotongan`,
      ),
    }));

    const batch: Bp21Batch = { tin, slips };
    const out = buildBp21Xml(batch);
    return {
      documentType,
      xml: out.xml,
      recordCount: out.count,
      warnings: out.warnings,
    };
  }

  if (documentType === 'BpnrBulk') {
    const sheet = findPrimarySingleSheet(sheets, 'BPNR');
    const table = extractTemplateTable(sheet.rows, true);
    const tin = resolveTin(options?.tin, table.tinFromSheet, 'NPWP Pemotong');
    if (table.headers.length === 0 || table.rows.length === 0) {
      throw new Error(`Sheet "${sheet.name}" harus memiliki header kolom dan minimal satu bukti potong BPNR.`);
    }

    const slips: BpnrEntry[] = table.rows.map((r, idx) => {
      const dobRaw = getCell(
        r,
        table.headers,
        'Tanggal Lahir',
        'CounterpartDob',
        'CounterpartDateOfBirth',
      );
      const deemedRaw = getCell(
        r,
        table.headers,
        'Perkiraan Penghasilan Neto (%)',
        'Deemed',
        'Persentase DPP',
      );
      return {
        taxPeriodMonth: parseIntField(
          getCell(r, table.headers, 'Masa Pajak', 'TaxPeriodMonth', 'Bulan', 'Month'),
          `BPNR baris ${idx + 1} Masa Pajak`,
        ),
        taxPeriodYear: parseIntField(
          getCell(r, table.headers, 'Tahun Pajak', 'TaxPeriodYear', 'Tahun', 'Year'),
          `BPNR baris ${idx + 1} Tahun Pajak`,
        ),
        counterpartTin: getCell(
          r,
          table.headers,
          'TIN Penerima (Non-Residen)',
          'NPWP/TIN Penerima',
          'TIN Penerima',
          'CounterpartTin',
          'CounterpartTIN',
        ),
        counterpartReceiptNumber: nullableCell(
          getCell(
            r,
            table.headers,
            'Nomor Tanda Terima/SKD',
            'Nomor Bukti Penerimaan',
            'CounterpartReceiptNumber',
          ),
        ),
        counterpartName: getCell(r, table.headers, 'Nama Penerima', 'CounterpartName'),
        counterpartCountry: getCell(r, table.headers, 'Negara Penerima', 'Negara', 'CounterpartCountry'),
        counterpartAddress: getCell(r, table.headers, 'Alamat Penerima', 'CounterpartAddress'),
        counterpartDob:
          dobRaw !== ''
            ? normalizeExcelIsoDate(dobRaw, `BPNR baris ${idx + 1} Tanggal Lahir`)
            : null,
        counterpartBirthCity: nullableCell(
          getCell(r, table.headers, 'Kota Kelahiran', 'Tempat Lahir', 'CounterpartBirthCity'),
        ),
        counterpartPassport: nullableCell(
          getCell(r, table.headers, 'Nomor Paspor', 'Paspor', 'CounterpartPassport'),
        ),
        counterpartKitas: nullableCell(
          getCell(r, table.headers, 'Nomor KITAS', 'KITAS', 'CounterpartKitas'),
        ),
        taxCertificate: (getCell(
          r,
          table.headers,
          'Fasilitas Pajak',
          'Fasilitas',
          'TaxCertificate',
        ) || 'N/A') as BpnrEntry['taxCertificate'],
        taxObjectCode: getCell(r, table.headers, 'Kode Objek Pajak', 'TaxObjectCode', 'KOP'),
        grossIncome: getCell(r, table.headers, 'Penghasilan Bruto', 'GrossIncome', 'Gross'),
        ...(deemedRaw !== '' ? { deemed: deemedRaw } : {}),
        rate: getCell(r, table.headers, 'Tarif', 'Tarif (%)', 'Rate'),
        document: getCell(
          r,
          table.headers,
          'Jenis Dok. Referensi',
          'Jenis Dokumen Referensi',
          'Jenis Dokumen',
          'Document',
        ),
        documentNumber: getCell(
          r,
          table.headers,
          'Nomor Dok. Referensi',
          'Nomor Dokumen Referensi',
          'Nomor Dokumen',
          'DocumentNumber',
        ),
        documentDate: normalizeExcelIsoDate(
          getCell(
            r,
            table.headers,
            'Tanggal Dok. Referensi',
            'Tanggal Dokumen Referensi',
            'Tanggal Dokumen',
            'DocumentDate',
          ),
          `BPNR baris ${idx + 1} Tanggal Dokumen`,
        ),
        govTreasurerOpt: (getCell(
          r,
          table.headers,
          'Opsi Pembayaran (Bendahara)',
          'Opsi Bendahara',
          'GovTreasurerOpt',
        ) || 'N/A') as BpnrEntry['govTreasurerOpt'],
        sp2dNumber: nullableCell(getCell(r, table.headers, 'Nomor SP2D', 'SP2DNumber', 'No SP2D')),
        withholdingDate: normalizeExcelIsoDate(
          getCell(r, table.headers, 'Tanggal Pemotongan', 'WithholdingDate'),
          `BPNR baris ${idx + 1} Tanggal Pemotongan`,
        ),
        withholderIdTku: getCell(
          r,
          table.headers,
          'ID TKU Pemotong',
          'WithholderIDTKU',
          'IDPlaceOfBusinessActivity',
        ),
      };
    });

    const batch: BpnrBatch = { tin, slips };
    const mod = (await import('./bpnr.js')) as unknown as BpnrModuleShape;
    const out = mod.buildBpnrBulkXml(batch);
    if (typeof out === 'string') {
      return { documentType, xml: out, recordCount: slips.length, warnings: [] };
    }
    return {
      documentType,
      xml: out.xml,
      recordCount: out.count ?? slips.length,
      warnings: out.warnings ?? [],
    };
  }

  // A1Bulk (BPA1)
  const sheet = findPrimarySingleSheet(sheets, 'BPA1', 'A1');
  const table = extractTemplateTable(sheet.rows, true);
  const tin = resolveTin(options?.tin, table.tinFromSheet, 'NPWP Pemotong');
  if (table.headers.length === 0 || table.rows.length === 0) {
    throw new Error(`Sheet "${sheet.name}" harus memiliki header kolom dan minimal satu bukti potong BPA1.`);
  }

  const slips: Bpa1Entry[] = table.rows.map((r, idx) => {
    const numMonthsRaw = getCell(r, table.headers, 'Jumlah Bulan', 'NumberOfMonths');
    const optDecimal = (...aliases: string[]): string | undefined => {
      const v = getCell(r, table.headers, ...aliases);
      return v !== '' ? v : undefined;
    };

    const incomeTaxBenefit = optDecimal('Tunjangan PPh', 'IncomeTaxBenefit');
    const otherBenefit = optDecimal('Tunjangan Lainnya/Lembur', 'OtherBenefit');
    const honorarium = optDecimal('Honorarium');
    const insurancePaidByEmployer = optDecimal(
      'Premi Asuransi Dibayar Pemberi Kerja',
      'InsurancePaidByEmployer',
    );
    const natura = optDecimal('Natura/Kenikmatan', 'Natura');
    const tantiemBonusThr = optDecimal('Tantiem/Bonus/THR', 'TantiemBonusThr');
    const pensionContributionJhtThtFee = optDecimal(
      'Iuran Pensiun/THT/JHT',
      'PensionContributionJhtThtFee',
    );
    const zakat = optDecimal('Zakat/Sumbangan Wajib', 'Zakat');

    const statusWithholdingRaw = getCell(
      r,
      table.headers,
      'Status Pemotongan',
      'StatusOfWithholding',
    );

    return {
      workForSecondEmployer: (getCell(
        r,
        table.headers,
        'Pegawai Lebih Dari Satu Pemberi Kerja',
        'WorkForSecondEmployer',
      ) || 'No') as 'Yes' | 'No',
      taxPeriodMonthStart: parseIntField(
        getCell(r, table.headers, 'Masa Pajak Awal', 'TaxPeriodMonthStart', 'Bulan Awal'),
        `BPA1 baris ${idx + 1} Masa Pajak Awal`,
      ),
      taxPeriodMonthEnd: parseIntField(
        getCell(r, table.headers, 'Masa Pajak Akhir', 'TaxPeriodMonthEnd', 'Bulan Akhir'),
        `BPA1 baris ${idx + 1} Masa Pajak Akhir`,
      ),
      taxPeriodYear: parseIntField(
        getCell(r, table.headers, 'Tahun Pajak', 'TaxPeriodYear', 'Tahun', 'Year'),
        `BPA1 baris ${idx + 1} Tahun Pajak`,
      ),
      counterpartOpt: (getCell(
        r,
        table.headers,
        'Status Pegawai (Resident/Foreign)',
        'Status Pegawai',
        'Status Penduduk',
        'CounterpartOpt',
      ) || 'Resident') as 'Resident' | 'Foreign',
      counterpartPassport: nullableCell(
        getCell(r, table.headers, 'Nomor Paspor', 'Paspor', 'CounterpartPassport'),
      ),
      counterpartTin: getCell(
        r,
        table.headers,
        'NPWP/NIK Pegawai',
        'NIK/NPWP Pegawai',
        'CounterpartTin',
        'CounterpartTIN',
      ),
      ptkpStatus: getCell(
        r,
        table.headers,
        'Status PTKP',
        'PTKP',
        'StatusTaxExemption',
        'TaxExemptOpt',
        'PtkpStatus',
      ),
      ...(statusWithholdingRaw !== ''
        ? { statusOfWithholding: statusWithholdingRaw as Bpa1Entry['statusOfWithholding'] }
        : {}),
      position: getCell(
        r,
        table.headers,
        'Jabatan',
        'Posisi',
        'Position',
        'CounterpartPosition',
      ),
      taxObjectCode:
        getCell(r, table.headers, 'Kode Objek Pajak', 'TaxObjectCode', 'KOP') || '21-100-01',
      ...(numMonthsRaw !== ''
        ? {
            numberOfMonths: parseIntField(numMonthsRaw, `BPA1 baris ${idx + 1} Jumlah Bulan`),
          }
        : {}),
      salaryPensionJhtTht: getCell(
        r,
        table.headers,
        'Gaji/Pensiun/THT/JHT',
        'SalaryPensionJhtTht',
        'Gaji',
      ),
      grossUpOpt: (getCell(r, table.headers, 'Skema Gross-Up', 'GrossUpOpt') || 'No') as
        | 'Yes'
        | 'No',
      ...(incomeTaxBenefit !== undefined ? { incomeTaxBenefit } : {}),
      ...(otherBenefit !== undefined ? { otherBenefit } : {}),
      ...(honorarium !== undefined ? { honorarium } : {}),
      ...(insurancePaidByEmployer !== undefined ? { insurancePaidByEmployer } : {}),
      ...(natura !== undefined ? { natura } : {}),
      ...(tantiemBonusThr !== undefined ? { tantiemBonusThr } : {}),
      ...(pensionContributionJhtThtFee !== undefined ? { pensionContributionJhtThtFee } : {}),
      ...(zakat !== undefined ? { zakat } : {}),
      prevWhTaxSlip: nullableCell(
        getCell(r, table.headers, 'Nomor Bukti Potong Sebelumnya', 'PrevWhTaxSlip'),
      ),
      taxCertificate:
        getCell(r, table.headers, 'Fasilitas Pajak', 'Fasilitas', 'TaxCertificate') || 'N/A',
      article21IncomeTax: getCell(
        r,
        table.headers,
        'PPh 21 Dipotong',
        'PPh21TelahDipotong',
        'Article21IncomeTax',
      ),
      idTku: getCell(
        r,
        table.headers,
        'ID TKU Pemotong',
        'ID TKU',
        'IDTKU',
        'IDPlaceOfBusinessActivity',
      ),
      withholdingDate: normalizeExcelIsoDate(
        getCell(r, table.headers, 'Tanggal Pemotongan', 'WithholdingDate'),
        `BPA1 baris ${idx + 1} Tanggal Pemotongan`,
      ),
    };
  });

  const batch: Bpa1Batch = { tin, slips };
  const mod = (await import('./bpa1.js')) as unknown as Bpa1ModuleShape;
  const out = mod.buildBpa1Xml(batch);
  if (typeof out === 'string') {
    return { documentType: 'A1Bulk', xml: out, recordCount: slips.length, warnings: [] };
  }
  return {
    documentType: 'A1Bulk',
    xml: out.xml,
    recordCount: out.count ?? slips.length,
    warnings: out.warnings ?? [],
  };
}

export async function convertCoretaxXmlToXlsxBuffer(
  xml: string,
): Promise<ConvertXmlToXlsxResult> {
  const documentType = detectCoretaxXmlTypeAll(xml);
  const sheets: XlsxSheetInput[] = [];
  let rowCount = 0;

  if (documentType === 'TaxInvoiceBulk') {
    const batch = parseTaxInvoiceXml(xml);
    const fakturRows: Array<Array<string | number | boolean | null>> = [
      ['NPWP Penjual', batch.sellerTin],
      [
        'Baris',
        'Tanggal Faktur',
        'Jenis Faktur',
        'Kode Transaksi',
        'Keterangan Tambahan',
        'Dokumen Pendukung',
        'Period Dok Pendukung',
        'Referensi',
        'Cap Fasilitas',
        'ID TKU Penjual',
        'NPWP/NIK Pembeli',
        'Jenis ID Pembeli',
        'Negara Pembeli',
        'Nomor Dokumen Pembeli',
        'Nama Pembeli',
        'Alamat Pembeli',
        'Email Pembeli',
        'ID TKU Pembeli',
      ],
    ];

    const detailRows: Array<Array<string | number | boolean | null>> = [
      [
        'Baris',
        'Barang/Jasa',
        'Kode Barang Jasa',
        'Nama Barang/Jasa',
        'Nama Satuan Ukur',
        'Harga Satuan',
        'Jumlah Barang Jasa',
        'Total Diskon',
        'DPP',
        'DPP Nilai Lain',
        'Tarif PPN',
        'PPN',
        'Tarif PPnBM',
        'PPnBM',
      ],
    ];

    batch.invoices.forEach((inv, idx) => {
      const rowKey = String(idx + 1);
      fakturRows.push([
        rowKey,
        inv.date,
        inv.type ?? 'Normal',
        inv.transactionCode,
        inv.additionalInfo ?? '',
        inv.supportingDocument ?? '',
        inv.supportingDocumentPeriod ?? '',
        inv.reference ?? '',
        inv.facilityStamp ?? '',
        inv.sellerIdTku,
        inv.buyerTin,
        inv.buyerIdType,
        inv.buyerCountry,
        inv.buyerDocumentNumber ?? '',
        inv.buyerName ?? '',
        inv.buyerAddress ?? '',
        inv.buyerEmail ?? '',
        inv.buyerIdTku,
      ]);

      for (const item of inv.items) {
        detailRows.push([
          rowKey,
          item.kind,
          item.code ?? '000000',
          item.name,
          item.unit,
          toExcelDecimalCell(item.price),
          toExcelDecimalCell(item.quantity),
          toExcelDecimalCell(item.totalDiscount, '0'),
          toExcelDecimalCell(item.taxBase),
          toExcelDecimalCell(item.otherTaxBase),
          toExcelDecimalCell(item.vatRate),
          toExcelDecimalCell(item.vat),
          toExcelDecimalCell(item.stlgRate, '0'),
          toExcelDecimalCell(item.stlg, '0'),
        ]);
        rowCount += 1;
      }
      rowCount += 1;
    });

    fakturRows.push(['END']);
    detailRows.push(['END']);
    sheets.push({ name: 'Faktur', rows: fakturRows });
    sheets.push({ name: 'DetailFaktur', rows: detailRows });
  } else if (documentType === 'InputTaxInvoiceReturn') {
    const batch = parseReturXml(xml);
    const returRows: Array<Array<string | number | boolean | null>> = [
      ['NPWP Pembeli', batch.buyerTin],
      [
        'Baris',
        'Nomor Faktur Pajak',
        'NPWP Penjual',
        'Tanggal Retur',
        'DPP Retur',
        'DPP Nilai Lain Retur',
        'PPN Retur',
        'PPnBM Retur',
      ],
    ];

    const detailRows: Array<Array<string | number | boolean | null>> = [
      [
        'Baris',
        'Barang/Jasa',
        'Kode Barang Jasa',
        'Nama Barang/Jasa',
        'Satuan Ukur',
        'Jumlah Barang Asal',
        'Harga Satuan',
        'Tarif PPnBM',
        'Jumlah Retur',
        'Diskon Retur',
        'Gunakan DPP Nilai Lain',
        'DPP Retur',
        'DPP Nilai Lain Retur',
        'PPN Retur',
        'PPnBM Retur',
      ],
    ];

    batch.returns.forEach((ret, idx) => {
      const rowKey = String(idx + 1);
      returRows.push([
        rowKey,
        ret.invoiceNumber,
        ret.sellerTin,
        ret.returnDate,
        ret.returnTaxBase !== undefined ? toExcelDecimalCell(ret.returnTaxBase) : '',
        ret.returnOtherTaxBase !== undefined ? toExcelDecimalCell(ret.returnOtherTaxBase) : '',
        ret.returnVat !== undefined ? toExcelDecimalCell(ret.returnVat) : '',
        ret.returnStlg !== undefined ? toExcelDecimalCell(ret.returnStlg, '0') : '',
      ]);

      for (const item of ret.rows) {
        detailRows.push([
          rowKey,
          item.type ?? 'A',
          item.code ?? '000000',
          item.name,
          item.unit,
          toExcelDecimalCell(item.quantity),
          toExcelDecimalCell(item.unitPrice),
          toExcelDecimalCell(item.stlgRate, '0'),
          toExcelDecimalCell(item.returnQuantity),
          toExcelDecimalCell(item.returnDiscount, '0'),
          item.useOtherTaxBase ? 'true' : 'false',
          item.returnTaxBase !== undefined ? toExcelDecimalCell(item.returnTaxBase) : '',
          item.returnOtherTaxBase !== undefined ? toExcelDecimalCell(item.returnOtherTaxBase) : '',
          item.returnVat !== undefined ? toExcelDecimalCell(item.returnVat) : '',
          item.returnStlg !== undefined ? toExcelDecimalCell(item.returnStlg, '0') : '',
        ]);
        rowCount += 1;
      }
      rowCount += 1;
    });

    returRows.push(['END']);
    detailRows.push(['END']);
    sheets.push({ name: 'Retur', rows: returRows });
    sheets.push({ name: 'DetailRetur', rows: detailRows });
  } else if (documentType === 'BpuBulk') {
    const batch = parseBpuBulkXml(xml);
    const rows: Array<Array<string | number | boolean | null>> = [
      ['NPWP Pemotong', batch.tin],
      [
        'Masa Pajak',
        'Tahun Pajak',
        'NPWP/NIK Penerima Penghasilan',
        'ID TKU Penerima Penghasilan',
        'Fasilitas Pajak',
        'Kode Objek Pajak',
        'DPP',
        'Tarif',
        'Jenis Dok. Referensi',
        'Nomor Dok. Referensi',
        'Tanggal Dok. Referensi',
        'ID TKU Pemotong',
        'Opsi Pembayaran (Bendahara)',
        'Nomor SP2D',
        'Tanggal Pemotongan',
      ],
    ];

    for (const s of batch.slips) {
      rows.push([
        s.taxPeriodMonth,
        s.taxPeriodYear,
        s.counterpartTin,
        s.recipientIdTku,
        s.taxCertificate ?? 'N/A',
        s.taxObjectCode,
        toExcelDecimalCell(s.taxBase),
        toExcelDecimalCell(s.rate),
        s.document,
        s.documentNumber,
        s.documentDate,
        s.withholderIdTku,
        s.govTreasurerOpt ?? 'N/A',
        s.sp2dNumber ?? '',
        s.withholdingDate,
      ]);
      rowCount += 1;
    }
    rows.push(['END']);
    sheets.push({ name: 'BPPU', rows });
  } else if (documentType === 'MmPayrollBulk') {
    const batch = parseBpmpXml(xml);
    const rows: Array<Array<string | number | boolean | null>> = [
      ['NPWP Pemotong', batch.tin],
      [
        'Masa Pajak',
        'Tahun Pajak',
        'Status Pegawai (Resident/Foreign)',
        'Nomor Paspor',
        'NPWP/NIK Pegawai',
        'Status PTKP',
        'Jabatan',
        'Fasilitas Pajak',
        'Kode Objek Pajak',
        'Penghasilan Bruto',
        'Tarif',
        'ID TKU Pemotong',
        'Tanggal Pemotongan',
      ],
    ];

    for (const s of batch.slips) {
      rows.push([
        s.taxPeriodMonth,
        s.taxPeriodYear,
        s.counterpartOpt ?? 'Resident',
        s.counterpartPassport ?? '',
        s.counterpartTin,
        s.ptkpStatus,
        s.position,
        s.taxCertificate ?? 'N/A',
        s.taxObjectCode ?? '21-100-01',
        toExcelDecimalCell(s.gross),
        s.rate !== undefined ? toExcelDecimalCell(s.rate) : '',
        s.idTku,
        s.withholdingDate,
      ]);
      rowCount += 1;
    }
    rows.push(['END']);
    sheets.push({ name: 'BPMP', rows });
  } else if (documentType === 'Bp21Bulk') {
    const batch = parseBp21Xml(xml);
    const rows: Array<Array<string | number | boolean | null>> = [
      ['NPWP Pemotong', batch.tin],
      [
        'Masa Pajak',
        'Tahun Pajak',
        'NPWP/NIK Penerima',
        'ID TKU Penerima',
        'Status PTKP',
        'Fasilitas Pajak',
        'Kode Objek Pajak',
        'Penghasilan Bruto',
        'DPP (%) / Deemed',
        'Tarif',
        'Jenis Dok. Referensi',
        'Nomor Dok. Referensi',
        'Tanggal Dok. Referensi',
        'ID TKU Pemotong',
        'Tanggal Pemotongan',
      ],
    ];

    for (const s of batch.slips) {
      rows.push([
        s.taxPeriodMonth,
        s.taxPeriodYear,
        s.counterpartTin,
        s.recipientIdTku,
        s.ptkpStatus,
        s.taxCertificate ?? 'N/A',
        s.taxObjectCode,
        toExcelDecimalCell(s.gross),
        toExcelDecimalCell(s.deemed, '50'),
        toExcelDecimalCell(s.rate),
        s.document,
        s.documentNumber,
        s.documentDate,
        s.withholderIdTku,
        s.withholdingDate,
      ]);
      rowCount += 1;
    }
    rows.push(['END']);
    sheets.push({ name: 'BP21', rows });
  } else if (documentType === 'BpnrBulk') {
    const mod = (await import('./bpnr.js')) as unknown as BpnrModuleShape;
    const batch = mod.parseBpnrBulkXml(xml);
    const rows: Array<Array<string | number | boolean | null>> = [
      ['NPWP Pemotong', batch.tin],
      [
        'Masa Pajak',
        'Tahun Pajak',
        'TIN Penerima (Non-Residen)',
        'Nomor Tanda Terima/SKD',
        'Nama Penerima',
        'Negara Penerima',
        'Alamat Penerima',
        'Tanggal Lahir',
        'Kota Kelahiran',
        'Nomor Paspor',
        'Nomor KITAS',
        'Fasilitas Pajak',
        'Kode Objek Pajak',
        'Penghasilan Bruto',
        'Perkiraan Penghasilan Neto (%)',
        'Tarif',
        'Jenis Dok. Referensi',
        'Nomor Dok. Referensi',
        'Tanggal Dok. Referensi',
        'Opsi Pembayaran (Bendahara)',
        'Nomor SP2D',
        'Tanggal Pemotongan',
        'ID TKU Pemotong',
      ],
    ];

    for (const s of batch.slips) {
      rows.push([
        s.taxPeriodMonth,
        s.taxPeriodYear,
        s.counterpartTin,
        s.counterpartReceiptNumber ?? '',
        s.counterpartName,
        s.counterpartCountry,
        s.counterpartAddress,
        s.counterpartDob ?? '',
        s.counterpartBirthCity ?? '',
        s.counterpartPassport ?? '',
        s.counterpartKitas ?? '',
        s.taxCertificate ?? 'N/A',
        s.taxObjectCode,
        toExcelDecimalCell(s.grossIncome),
        s.deemed !== undefined ? toExcelDecimalCell(s.deemed) : '',
        toExcelDecimalCell(s.rate),
        s.document,
        s.documentNumber,
        s.documentDate,
        s.govTreasurerOpt ?? 'N/A',
        s.sp2dNumber ?? '',
        s.withholdingDate,
        s.withholderIdTku,
      ]);
      rowCount += 1;
    }
    rows.push(['END']);
    sheets.push({ name: 'BPNR', rows });
  } else {
    const mod = (await import('./bpa1.js')) as unknown as Bpa1ModuleShape;
    const batch = mod.parseBpa1Xml(xml);
    const rows: Array<Array<string | number | boolean | null>> = [
      ['NPWP Pemotong', batch.tin],
      [
        'Pegawai Lebih Dari Satu Pemberi Kerja',
        'Masa Pajak Awal',
        'Masa Pajak Akhir',
        'Tahun Pajak',
        'Status Pegawai (Resident/Foreign)',
        'Nomor Paspor',
        'NPWP/NIK Pegawai',
        'Status PTKP',
        'Status Pemotongan',
        'Jabatan',
        'Kode Objek Pajak',
        'Jumlah Bulan',
        'Gaji/Pensiun/THT/JHT',
        'Skema Gross-Up',
        'Tunjangan PPh',
        'Tunjangan Lainnya/Lembur',
        'Honorarium',
        'Premi Asuransi Dibayar Pemberi Kerja',
        'Natura/Kenikmatan',
        'Tantiem/Bonus/THR',
        'Iuran Pensiun/THT/JHT',
        'Zakat/Sumbangan Wajib',
        'Nomor Bukti Potong Sebelumnya',
        'Fasilitas Pajak',
        'PPh 21 Dipotong',
        'ID TKU Pemotong',
        'Tanggal Pemotongan',
      ],
    ];

    for (const s of batch.slips) {
      rows.push([
        s.workForSecondEmployer ?? 'No',
        s.taxPeriodMonthStart,
        s.taxPeriodMonthEnd,
        s.taxPeriodYear,
        s.counterpartOpt ?? 'Resident',
        s.counterpartPassport ?? '',
        s.counterpartTin,
        s.ptkpStatus,
        s.statusOfWithholding ?? 'FullYear',
        s.position,
        s.taxObjectCode ?? '21-100-01',
        s.numberOfMonths ?? '',
        toExcelDecimalCell(s.salaryPensionJhtTht),
        s.grossUpOpt ?? 'No',
        toExcelDecimalCell(s.incomeTaxBenefit, '0'),
        toExcelDecimalCell(s.otherBenefit, '0'),
        toExcelDecimalCell(s.honorarium, '0'),
        toExcelDecimalCell(s.insurancePaidByEmployer, '0'),
        toExcelDecimalCell(s.natura, '0'),
        toExcelDecimalCell(s.tantiemBonusThr, '0'),
        toExcelDecimalCell(s.pensionContributionJhtThtFee, '0'),
        toExcelDecimalCell(s.zakat, '0'),
        s.prevWhTaxSlip ?? '',
        s.taxCertificate ?? 'N/A',
        toExcelDecimalCell(s.article21IncomeTax),
        s.idTku,
        s.withholdingDate,
      ]);
      rowCount += 1;
    }
    rows.push(['END']);
    sheets.push({ name: 'BPA1', rows });
  }

  const buffer = writeXlsxBuffer(sheets);
  return {
    documentType,
    buffer,
    sheetNames: sheets.map((s) => s.name),
    rowCount,
  };
}
