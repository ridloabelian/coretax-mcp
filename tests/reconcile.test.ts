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
});
