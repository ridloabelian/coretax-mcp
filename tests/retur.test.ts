import { describe, expect, it } from 'vitest';
import { buildReturXml, CoretaxValidationError, parseReturXml, validateReturBatch } from '../src/index.js';

describe('Retur Faktur Pajak Masukan (InputTaxInvoiceReturn)', () => {
  it('generates valid DD-MM-YYYY XML with auto-computed footer and round-trips', () => {
    const xml = buildReturXml({
      buyerTin: '0123456789012345',
      returns: [
        {
          invoiceNumber: '04002600000000001',
          sellerTin: '0987654321098765',
          returnDate: '2026-05-14',
          rows: [
            {
              type: 'A',
              name: 'Komponen Elektronik',
              code: '000000',
              quantity: 10,
              unit: 'UM.0018',
              unitPrice: 1_200_000,
              returnQuantity: 5,
              useOtherTaxBase: true,
            },
          ],
        },
      ],
    });

    expect(xml).toContain('<InputTaxInvoiceReturn>');
    expect(xml).toContain('<ReturnDate>14-05-2026</ReturnDate>');
    expect(xml).toContain('<ReturnTaxBase>6000000</ReturnTaxBase>');
    expect(xml).toContain('<ReturnOtherTaxBase>5500000</ReturnOtherTaxBase>');
    expect(xml).toContain('<ReturnVAT>660000</ReturnVAT>');
    expect(xml).toContain('<ReturnOtherTaxBaseCheck>true</ReturnOtherTaxBaseCheck>');
    expect(xml).toContain('<ReturnVATTotal>660000</ReturnVATTotal>');

    const parsed = parseReturXml(xml);
    expect(parsed.buyerTin).toBe('0123456789012345');
    expect(parsed.returns[0]?.invoiceNumber).toBe('04002600000000001');
    expect(validateReturBatch(parsed).valid).toBe(true);
  });

  it('rejects non-17-digit invoice number and return quantity exceeding original', () => {
    const res = validateReturBatch({
      buyerTin: '0123456789012345',
      returns: [
        {
          invoiceNumber: '12345',
          sellerTin: '0987654321098765',
          returnDate: '2026-05-14',
          rows: [
            {
              name: 'Barang',
              quantity: 2,
              unit: 'UM.0018',
              unitPrice: 100000,
              returnQuantity: 5,
            },
          ],
        },
      ],
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === 'INVALID_INVOICE_NUMBER')).toBe(true);
    expect(res.errors.some((e) => e.code === 'RETURN_QTY_EXCEEDS_ORIG')).toBe(true);
    expect(() =>
      buildReturXml({
        buyerTin: '0123456789012345',
        returns: [
          {
            invoiceNumber: '12345',
            sellerTin: '0987654321098765',
            returnDate: '2026-05-14',
            rows: [{ name: 'X', quantity: 1, unit: 'UM.0018', unitPrice: 1000, returnQuantity: 2 }],
          },
        ],
      }),
    ).toThrow(CoretaxValidationError);
  });
});
