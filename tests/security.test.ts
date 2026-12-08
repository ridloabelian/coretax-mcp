import { describe, expect, it } from 'vitest';
import {
  convertNpwp15To16,
  parseAndAuditCoretaxXml,
  parseXmlSafe,
  validateFakturNumber17,
} from '../src/index.js';

describe('Security & Identifier Guardrails', () => {
  it('blocks XXE DOCTYPE and ENTITY declarations', () => {
    const xxe = `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<TaxInvoiceBulk><TIN>&xxe;</TIN></TaxInvoiceBulk>`;
    expect(() => parseXmlSafe(xxe)).toThrow(/XXE/i);
    expect(() => parseAndAuditCoretaxXml(xxe)).toThrow(/XXE/i);
  });

  it('preserves leading zeros in 16-digit TIN and 22-digit NITKU during XML audit', () => {
    const xml = `<?xml version="1.0" encoding="utf-8" ?>
<TaxInvoiceBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <TIN>0001234567890123</TIN>
  <ListOfTaxInvoice>
    <TaxInvoice>
      <TaxInvoiceDate>2026-04-01</TaxInvoiceDate>
      <TaxInvoiceOpt>Normal</TaxInvoiceOpt>
      <TrxCode>04</TrxCode>
      <AddInfo/>
      <CustomDoc/>
      <CustomDocMonthYear/>
      <RefDesc/>
      <FacilityStamp/>
      <SellerIDTKU>0001234567890123000000</SellerIDTKU>
      <BuyerTin>0000000000000000</BuyerTin>
      <BuyerDocument>National ID</BuyerDocument>
      <BuyerCountry>IDN</BuyerCountry>
      <BuyerDocumentNumber>3273010101900001</BuyerDocumentNumber>
      <BuyerName>Ahmad</BuyerName>
      <BuyerAdress>Bandung</BuyerAdress>
      <BuyerEmail/>
      <BuyerIDTKU>000000</BuyerIDTKU>
      <ListOfGoodService>
        <GoodService>
          <Opt>B</Opt>
          <Code>000000</Code>
          <Name>Jasa</Name>
          <Unit>UM.0030</Unit>
          <Price>12000000</Price>
          <Qty>1</Qty>
          <TotalDiscount>0</TotalDiscount>
          <TaxBase>12000000</TaxBase>
          <OtherTaxBase>11000000</OtherTaxBase>
          <VATRate>12</VATRate>
          <VAT>1320000</VAT>
          <STLGRate>0</STLGRate>
          <STLG>0</STLG>
        </GoodService>
      </ListOfGoodService>
    </TaxInvoice>
  </ListOfTaxInvoice>
</TaxInvoiceBulk>`;
    const audited = parseAndAuditCoretaxXml(xml);
    expect(audited.valid).toBe(true);
    expect(audited.summary['sellerTin']).toBe('0001234567890123');
    if (audited.documentType === 'TaxInvoiceBulk') {
      expect(audited.data.invoices[0]?.buyerTin).toBe('0000000000000000');
      expect(audited.data.invoices[0]?.buyerIdTku).toBe('000000');
    }
  });

  it('refuses mechanical 0-prefix NPWP conversion for resident individuals and validates 17-digit faktur', () => {
    const ind = convertNpwp15To16('12.345.678.9-012.000', 'resident_individual');
    expect(ind.success).toBe(false);

    const corp = convertNpwp15To16('01.234.567.8-901.000', 'entity');
    expect(corp.success).toBe(true);
    expect(corp.npwp16).toBe('0012345678901000');
    expect(corp.defaultNitku22).toBe('0012345678901000000000');

    const f17 = validateFakturNumber17('04002600000000001');
    expect(f17.valid).toBe(true);
    expect(f17.trxCode).toBe('04');
    expect(f17.statusCode).toBe('00');
    expect(f17.serial13).toBe('2600000000001');
  });
});
