import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildTaxInvoiceXml,
  calculatePpnItem,
  CoretaxValidationError,
  parseFakturCsvToBatch,
  parseTaxInvoiceXml,
  validateTaxInvoiceBatch,
} from '../src/index.js';

const FIXTURE_PATH = path.resolve(import.meta.dirname, 'fixtures/sample-faktur-pk-v1.4.xml');

describe('e-Faktur Keluaran (TaxInvoiceBulk)', () => {
  it('reproduces official DJP Sample Faktur PK Template v1.4 character-for-character', () => {
    const officialXml = fs.readFileSync(FIXTURE_PATH, 'utf8').trim();
    const parsed = parseTaxInvoiceXml(officialXml);
    const regenerated = buildTaxInvoiceXml(parsed).trim();
    expect(regenerated).toBe(officialXml);

    // DJP sample uses IND (India) for a domestic buyer and empty name/address, which must trigger warnings only
    const val = validateTaxInvoiceBatch(parsed);
    expect(val.valid).toBe(true);
    expect(val.warnings.some((w) => w.code === 'COUNTRY_IND_WARNING')).toBe(true);
    expect(val.warnings.some((w) => w.code === 'EMPTY_BUYER_NAME')).toBe(true);
  });

  it('calculates PMK 131/2024 11/12 OtherTaxBase and 12% VAT deterministically', () => {
    const res = calculatePpnItem({
      price: 12_000_000,
      quantity: 1,
      regime: 'pmk131_non_luxury',
    });
    expect(res.taxBase).toBe('12000000');
    expect(res.otherTaxBase).toBe('11000000');
    expect(res.vatRate).toBe('12');
    expect(res.vat).toBe('1320000');
    expect(res.invoiceTotal).toBe('13320000');
  });

  it('validates TrxCode 07/08 TD codes and non-TIN buyer rules', () => {
    const batchInvalid = {
      sellerTin: '0123456789012345',
      invoices: [
        {
          date: '2026-03-10',
          transactionCode: '07',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0987654321098765',
          buyerIdType: 'National ID' as const,
          buyerCountry: 'IDN',
          buyerIdTku: '0987654321098765000000',
          items: [
            {
              kind: 'A' as const,
              name: 'Laptop',
              unit: 'UM.0018',
              price: 10000000,
              quantity: 1,
              taxBase: 10000000,
              otherTaxBase: 10000000,
              vatRate: 12,
              vat: 1200000,
            },
          ],
        },
      ],
    };

    const res = validateTaxInvoiceBatch(batchInvalid);
    expect(res.valid).toBe(false);
    const codes = new Set(res.errors.map((e) => e.code));
    expect(codes.has('MISSING_ADDITIONAL_INFO')).toBe(true);
    expect(codes.has('MISSING_FACILITY_STAMP')).toBe(true);
    expect(codes.has('NON_TIN_MUST_USE_ZERO_NPWP')).toBe(true);
    expect(codes.has('NON_TIN_IDTKU')).toBe(true);
    expect(codes.has('MISSING_BUYER_DOC_NUMBER')).toBe(true);
    expect(codes.has('MISSING_BUYER_ADDRESS')).toBe(true);
    expect(codes.has('MISSING_BUYER_NAME')).toBe(true);

    expect(() => buildTaxInvoiceXml(batchInvalid)).toThrow(CoretaxValidationError);
  });

  it('rejects float noise, NaN, and negative decimals', () => {
    const batch = {
      sellerTin: '0123456789012345',
      invoices: [
        {
          date: '2026-04-01',
          transactionCode: '04',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0000000000000000',
          buyerIdType: 'National ID' as const,
          buyerCountry: 'IDN',
          buyerDocumentNumber: '3273010101900001',
          buyerName: 'Budi',
          buyerAddress: 'Bandung',
          buyerIdTku: '000000',
          items: [
            {
              kind: 'B' as const,
              name: 'Jasa Konsultasi',
              unit: 'UM.0018',
              price: 0.1 + 0.2,
              quantity: Number.NaN,
              taxBase: 12000000,
              otherTaxBase: 11000000,
              vatRate: 12,
              vat: 1320000,
            },
          ],
        },
      ],
    };
    const res = validateTaxInvoiceBatch(batch);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.path.endsWith('.price'))).toBe(true);
    expect(res.errors.some((e) => e.path.endsWith('.quantity') && e.code === 'DECIMAL_NOT_FINITE')).toBe(true);
  });

  it('parses DJP CSV sheets and rejects US M/D/YYYY date format', () => {
    const fakturCsv = [
      'NPWP Penjual,0123456789012345',
      'Baris,Tanggal Faktur,Jenis Faktur,Kode Transaksi,Keterangan Tambahan,Dokumen Pendukung,Period Dok Pendukung,Referensi,Cap Fasilitas,ID TKU Penjual,NPWP/NIK Pembeli,Jenis ID Pembeli,Negara Pembeli,Nomor Dokumen Pembeli,Nama Pembeli,Alamat Pembeli,Email Pembeli,ID TKU Pembeli',
      '1,08/04/2026,Normal,04,,,,, ,0123456789012345000000,0987654321098765,TIN,IDN,,PT Maju,Jakarta,finance@maju.id,0987654321098765000000',
    ].join('\n');
    const detailCsv = [
      'Baris,Barang/Jasa,Kode Barang Jasa,Nama Barang/Jasa,Nama Satuan Ukur,Harga Satuan,Jumlah Barang Jasa,Total Diskon,DPP,DPP Nilai Lain,Tarif PPN,PPN,Tarif PPnBM,PPnBM',
      '1,B,000000,Jasa Audit,UM.0030,12000000,1,0,12000000,11000000,12,1320000,0,0',
    ].join('\n');

    const batch = parseFakturCsvToBatch(fakturCsv, detailCsv);
    expect(batch.sellerTin).toBe('0123456789012345');
    expect(batch.invoices[0]?.date).toBe('2026-04-08');
    const xml = buildTaxInvoiceXml(batch);
    expect(xml).toContain('<BuyerAdress>Jakarta</BuyerAdress>');

    const usDateCsv = fakturCsv.replace('08/04/2026', '4/8/2026');
    expect(() => parseFakturCsvToBatch(usDateCsv, detailCsv)).toThrow(/format US/);
  });

  it('parses 18-column Excel-padded NPWP Penjual CSV with blank spacer rows and END sentinel rows', () => {
    const fakturCsv = [
      'NPWP Penjual,0123456789012345,,,,,,,,,,,,,,,,',
      ',,,,,,,,,,,,,,,,,',
      'Baris,Tanggal Faktur,Jenis Faktur,Kode Transaksi,Keterangan Tambahan,Dokumen Pendukung,Period Dok Pendukung,Referensi,Cap Fasilitas,ID TKU Penjual,NPWP/NIK Pembeli,Jenis ID Pembeli,Negara Pembeli,Nomor Dokumen Pembeli,Nama Pembeli,Alamat Pembeli,Email Pembeli,ID TKU Pembeli',
      '1,08/04/2026,Normal,04,,,,,,0123456789012345000000,0987654321098765,TIN,IDN,,PT Maju,Jakarta,finance@maju.id,0987654321098765000000',
      'END,,,,,,,,,,,,,,,,,',
    ].join('\n');
    const detailCsv = [
      ',,,,,,,,,,,,,',
      'Baris,Barang/Jasa,Kode Barang Jasa,Nama Barang/Jasa,Nama Satuan Ukur,Harga Satuan,Jumlah Barang Jasa,Total Diskon,DPP,DPP Nilai Lain,Tarif PPN,PPN,Tarif PPnBM,PPnBM',
      '1,B,000000,Jasa Audit,UM.0030,12000000,1,0,12000000,11000000,12,1320000,0,0',
      ',end,,,,,,,,,,,,',
    ].join('\n');

    const batch = parseFakturCsvToBatch(fakturCsv, detailCsv);
    expect(batch.sellerTin).toBe('0123456789012345');
    expect(batch.invoices).toHaveLength(1);
    expect(batch.invoices[0]?.date).toBe('2026-04-08');
    expect(batch.invoices[0]?.items).toHaveLength(1);
    expect(validateTaxInvoiceBatch(batch).valid).toBe(true);
    expect(buildTaxInvoiceXml(batch)).toContain('<TIN>0123456789012345</TIN>');
  });

  it('emits empty <BuyerDocumentNumber/> when buyerIdType is TIN and buyerDocumentNumber is "-"', () => {
    const xml = buildTaxInvoiceXml({
      sellerTin: '0123456789012345',
      invoices: [
        {
          date: '2026-04-10',
          transactionCode: '04',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0987654321098765',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerDocumentNumber: '-',
          buyerName: 'PT Pembeli',
          buyerAddress: 'Bandung',
          buyerIdTku: '0987654321098765000000',
          items: [
            {
              kind: 'B',
              name: 'Jasa Sewa Cloud',
              unit: 'UM.0024',
              price: 12_000_000,
              quantity: 1,
              taxBase: 12_000_000,
              otherTaxBase: 11_000_000,
              vatRate: 12,
              vat: 1_320_000,
            },
          ],
        },
      ],
    });
    expect(xml).toContain('<BuyerDocumentNumber/>');
    expect(xml).not.toContain('<BuyerDocumentNumber>-</BuyerDocumentNumber>');
  });
});
