import { describe, expect, it } from 'vitest';
import { buildReturXml, buildTaxInvoiceXml, reconcileSptMasaPpn } from '../src/index.js';

describe('SPT Masa PPN Reconciliation', () => {
  it('excludes collector (02/03), not-collected (07), and exempt (08) output VAT and nets returns', () => {
    const outXml = buildTaxInvoiceXml({
      sellerTin: '0123456789012345',
      invoices: [
        // 04: self-collected 1,320,000
        {
          date: '2026-05-05',
          transactionCode: '04',
          reference: 'INV-01',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0987654321098765',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT A',
          buyerAddress: 'Jakarta',
          buyerIdTku: '0987654321098765000000',
          items: [
            {
              kind: 'B',
              name: 'Jasa SaaS',
              unit: 'UM.0018',
              price: 12_000_000,
              quantity: 1,
              taxBase: 12_000_000,
              otherTaxBase: 11_000_000,
              vatRate: 12,
              vat: 1_320_000,
            },
          ],
        },
        // 02: government collector 660,000 (excluded from own payable!)
        {
          date: '2026-05-06',
          transactionCode: '02',
          reference: 'INV-02',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0011223344556677',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'Bendahara Dinas',
          buyerAddress: 'Bandung',
          buyerIdTku: '0011223344556677000000',
          items: [
            {
              kind: 'A',
              name: 'Barang Pemerintah',
              unit: 'UM.0018',
              price: 6_000_000,
              quantity: 1,
              taxBase: 6_000_000,
              otherTaxBase: 5_500_000,
              vatRate: 12,
              vat: 660_000,
            },
          ],
        },
        // 07: not collected 550,000 (excluded!)
        {
          date: '2026-05-07',
          transactionCode: '07',
          additionalInfo: 'TD.00501',
          facilityStamp: 'TD.01101',
          reference: 'INV-03',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0998877665544332',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT Kawasan Bebas',
          buyerAddress: 'Batam',
          buyerIdTku: '0998877665544332000000',
          items: [
            {
              kind: 'A',
              name: 'Barang KEK',
              unit: 'UM.0018',
              price: 5_000_000,
              quantity: 1,
              taxBase: 5_000_000,
              otherTaxBase: 5_000_000,
              vatRate: 11,
              vat: 550_000,
            },
          ],
        },
      ],
    });

    const inputReturXml = buildReturXml({
      buyerTin: '0123456789012345',
      returns: [
        {
          invoiceNumber: '04002600000000009',
          sellerTin: '0987654321098765',
          returnDate: '2026-05-20',
          rows: [
            {
              name: 'Kertas',
              quantity: 2,
              unit: 'UM.0022',
              unitPrice: 1_200_000,
              returnQuantity: 1,
              useOtherTaxBase: true,
            },
          ],
        },
      ],
    });

    const rec = reconcileSptMasaPpn({
      outputInvoicesXml: [outXml],
      manualInputEntries: [{ taxBase: 6_000_000, vat: 660_000, creditable: true }],
      inputReturnsXml: [inputReturXml], // reduces creditable input VAT by 132,000
      priorPeriodCompensation: 100_000,
    });

    expect(rec.vatOutputSelfCollected).toBe('1320000');
    expect(rec.vatOutputCollector).toBe('660000');
    expect(rec.vatOutputNotCollected).toBe('550000');
    expect(rec.vatInputCreditable).toBe('660000');
    expect(rec.inputReturnsVat).toBe('132000');
    expect(rec.netVatInput).toBe('528000');
    // Balance = 1,320,000 - 528,000 - 100,000 = 692,000
    expect(rec.vatBalance).toBe('692000');
    expect(rec.status).toBe('kurang_bayar');
  });

  it('treats TrxCode 05 input VAT as non-creditable, excludes 02/07 output returns, and deducts 05 input returns from non-creditable VAT', () => {
    const outXml = buildTaxInvoiceXml({
      sellerTin: '0123456789012345',
      invoices: [
        {
          date: '2026-05-05',
          transactionCode: '04',
          reference: 'OUT-04',
          sellerIdTku: '0123456789012345000000',
          buyerTin: '0987654321098765',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT Buyer',
          buyerAddress: 'Jakarta',
          buyerIdTku: '0987654321098765000000',
          items: [
            {
              kind: 'B',
              name: 'Jasa Cloud',
              unit: 'UM.0018',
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

    const inXml = buildTaxInvoiceXml({
      sellerTin: '0987654321098765',
      invoices: [
        // 04: creditable 440,000
        {
          date: '2026-05-08',
          transactionCode: '04',
          reference: 'IN-04',
          sellerIdTku: '0987654321098765000000',
          buyerTin: '0123456789012345',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT Self',
          buyerAddress: 'Bandung',
          buyerIdTku: '0123456789012345000000',
          items: [
            {
              kind: 'A',
              name: 'Perangkat',
              unit: 'UM.0018',
              price: 4_000_000,
              quantity: 1,
              taxBase: 4_000_000,
              otherTaxBase: 3_666_667,
              vatRate: 12,
              vat: 440_000,
            },
          ],
        },
        // 05: besaran tertentu 110,000 -> non-creditable
        {
          date: '2026-05-09',
          transactionCode: '05',
          reference: 'IN-05',
          sellerIdTku: '0987654321098765000000',
          buyerTin: '0123456789012345',
          buyerIdType: 'TIN',
          buyerCountry: 'IDN',
          buyerName: 'PT Self',
          buyerAddress: 'Bandung',
          buyerIdTku: '0123456789012345000000',
          items: [
            {
              kind: 'B',
              name: 'Pengiriman Paket',
              unit: 'UM.0018',
              price: 10_000_000,
              quantity: 1,
              taxBase: 10_000_000,
              otherTaxBase: 916_667,
              vatRate: 12,
              vat: 110_000,
            },
          ],
        },
      ],
    });

    const outReturn02Xml = buildReturXml({
      buyerTin: '0011223344556677',
      returns: [
        {
          invoiceNumber: '02002600000000001',
          sellerTin: '0123456789012345',
          returnDate: '2026-05-15',
          rows: [
            {
              name: 'Barang Pemerintah',
              quantity: 2,
              unit: 'UM.0018',
              unitPrice: 1_200_000,
              returnQuantity: 1,
              useOtherTaxBase: true,
            },
          ],
        },
      ],
    });

    const outReturn07Xml = buildReturXml({
      buyerTin: '0998877665544332',
      returns: [
        {
          invoiceNumber: '07002600000000002',
          sellerTin: '0123456789012345',
          returnDate: '2026-05-16',
          rows: [
            {
              name: 'Barang KEK',
              quantity: 2,
              unit: 'UM.0018',
              unitPrice: 1_200_000,
              returnQuantity: 1,
              useOtherTaxBase: true,
            },
          ],
        },
      ],
    });

    const inReturn05Xml = buildReturXml({
      buyerTin: '0123456789012345',
      returns: [
        {
          invoiceNumber: '05002600000000003',
          sellerTin: '0987654321098765',
          returnDate: '2026-05-20',
          returnTaxBase: 5_000_000,
          returnOtherTaxBase: 458_333,
          returnVat: 55_000,
          rows: [
            {
              name: 'Pengiriman Paket',
              quantity: 2,
              unit: 'UM.0018',
              unitPrice: 5_000_000,
              returnQuantity: 1,
              returnTaxBase: 5_000_000,
              returnOtherTaxBase: 458_333,
              returnVat: 55_000,
            },
          ],
        },
      ],
    });

    const rec = reconcileSptMasaPpn({
      outputInvoicesXml: [outXml],
      inputInvoicesXml: [inXml],
      manualInputEntries: [{ trxCode: '05', taxBase: 1_000_000, vat: 11_000 }],
      outputReturnsXml: [outReturn02Xml, outReturn07Xml],
      inputReturnsXml: [inReturn05Xml],
    });

    expect(rec.vatOutputSelfCollected).toBe('1320000');
    expect(rec.outputReturnsVat).toBe('0');
    expect(rec.netVatOutput).toBe('1320000');
    expect(rec.warnings).toHaveLength(2);
    expect(rec.warnings.some((w) => w.includes('02002600000000001'))).toBe(true);
    expect(rec.warnings.some((w) => w.includes('07002600000000002'))).toBe(true);

    expect(rec.vatInputCreditable).toBe('440000');
    expect(rec.inputReturnsVat).toBe('0');
    expect(rec.netVatInput).toBe('440000');
    // 110,000 (XML 05) + 11,000 (manual 05) - 55,000 (input return 05) = 66,000
    expect(rec.vatInputNonCreditable).toBe('66000');
    // Balance = 1,320,000 - 440,000 = 880,000
    expect(rec.vatBalance).toBe('880000');
    expect(rec.status).toBe('kurang_bayar');

    // Clamp vatInputNonCreditable >= 0 when 05 input return exceeds non-creditable input VAT
    const clamped = reconcileSptMasaPpn({
      inputReturnsXml: [inReturn05Xml],
    });
    expect(clamped.vatInputNonCreditable).toBe('0');
    expect(clamped.inputReturnsVat).toBe('0');
  });
});
