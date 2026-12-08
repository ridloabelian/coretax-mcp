import {
  ADDITIONAL_INFO,
  BUYER_ID_TYPES,
  COUNTRIES,
  FACILITY_STAMPS,
  GOODS_SERVICES,
  TRANSACTION_CODES,
  UNITS,
  type FacilityTrxCode,
} from '../data/djp-reference.js';
import {
  isExactDigits,
  isValidIsoDate,
  isValidMonthYear,
  NON_TIN_BUYER_IDTKU,
  toIsoDateFromDmySlash,
  validateNitku22,
  validateNpwp16,
  ZERO_NPWP_16,
} from './identifiers.js';
import {
  CoretaxValidationError,
  type DecimalInput,
  type TaxInvoice,
  type TaxInvoiceBatch,
  type TaxInvoiceItem,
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
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type PpnRegime = 'pmk131_non_luxury' | 'luxury_12' | 'custom';

export interface CalculatePpnInput {
  price: DecimalInput;
  quantity: DecimalInput;
  totalDiscount?: DecimalInput;
  regime?: PpnRegime;
  customOtherTaxBase?: DecimalInput;
  customVatRate?: DecimalInput;
  stlgRate?: DecimalInput;
}

export interface CalculatePpnOutput {
  regime: PpnRegime;
  grossAmount: string;
  totalDiscount: string;
  taxBase: string;
  otherTaxBase: string;
  vatRate: string;
  vat: string;
  stlgRate: string;
  stlg: string;
  invoiceTotal: string;
}

export function calculatePpnItem(input: CalculatePpnInput): CalculatePpnOutput {
  const priceRes = tryParseDecimalToCents(input.price);
  if (!priceRes.ok) throw new Error(`price: ${priceRes.message}`);
  const qtyRes = tryParseDecimalToCents(input.quantity);
  if (!qtyRes.ok) throw new Error(`quantity: ${qtyRes.message}`);
  const discRes = tryParseDecimalToCents(input.totalDiscount ?? 0);
  if (!discRes.ok) throw new Error(`totalDiscount: ${discRes.message}`);

  const exactGrossCents = (priceRes.cents * qtyRes.cents + 50n) / 100n;
  if (discRes.cents > exactGrossCents) {
    throw new Error('totalDiscount tidak boleh melebihi price * quantity.');
  }
  const taxBaseCents = exactGrossCents - discRes.cents;
  const regime: PpnRegime = input.regime ?? 'pmk131_non_luxury';

  let otherTaxBaseCents: bigint;
  let vatRateCents: bigint;
  let stlgRateCents = 0n;

  if (regime === 'pmk131_non_luxury') {
    otherTaxBaseCents = roundRatioToWholeRupiahCents(taxBaseCents, 11n, 12n);
    vatRateCents = 1200n; // 12%
  } else if (regime === 'luxury_12') {
    otherTaxBaseCents = taxBaseCents;
    vatRateCents = 1200n; // 12%
  } else {
    if (input.customOtherTaxBase !== undefined) {
      const otbRes = tryParseDecimalToCents(input.customOtherTaxBase);
      if (!otbRes.ok) throw new Error(`customOtherTaxBase: ${otbRes.message}`);
      otherTaxBaseCents = otbRes.cents;
    } else {
      otherTaxBaseCents = taxBaseCents;
    }
    const rateRes = tryParseDecimalToCents(input.customVatRate ?? 12);
    if (!rateRes.ok) throw new Error(`customVatRate: ${rateRes.message}`);
    vatRateCents = rateRes.cents;
  }

  if (input.stlgRate !== undefined) {
    const stlgRateRes = tryParseDecimalToCents(input.stlgRate);
    if (!stlgRateRes.ok) throw new Error(`stlgRate: ${stlgRateRes.message}`);
    stlgRateCents = stlgRateRes.cents;
  }

  // VAT = otherTaxBase * (vatRate / 100) => vatRateCents / 10000
  const vatCents = roundRatioToWholeRupiahCents(otherTaxBaseCents, vatRateCents, 10000n);
  const stlgCents = roundRatioToWholeRupiahCents(otherTaxBaseCents, stlgRateCents, 10000n);
  const totalCents = taxBaseCents + vatCents + stlgCents;

  return {
    regime,
    grossAmount: centsToXmlString(exactGrossCents),
    totalDiscount: centsToXmlString(discRes.cents),
    taxBase: centsToXmlString(taxBaseCents),
    otherTaxBase: centsToXmlString(otherTaxBaseCents),
    vatRate: centsToXmlString(vatRateCents),
    vat: centsToXmlString(vatCents),
    stlgRate: centsToXmlString(stlgRateCents),
    stlg: centsToXmlString(stlgCents),
    invoiceTotal: centsToXmlString(totalCents),
  };
}

function checkTextField(
  issues: ValidationIssue[],
  path: string,
  value: string | undefined,
  maxLen = 1000,
): string {
  const str = value ?? '';
  if (hasIllegalXmlChars(str)) {
    issues.push({
      path,
      code: 'ILLEGAL_XML_CHAR',
      severity: 'error',
      message: 'Teks mengandung karakter kontrol yang tidak valid untuk XML.',
    });
  }
  if (str.length > maxLen) {
    issues.push({
      path,
      code: 'TEXT_TOO_LONG',
      severity: 'error',
      message: `Panjang teks melebihi batas maksimal ${maxLen} karakter.`,
    });
  }
  return str;
}

export function validateTaxInvoices(batch: TaxInvoiceBatch): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  const sellerCheck = validateNpwp16(batch.sellerTin ?? '');
  if (!sellerCheck.valid || sellerCheck.isZeroPlaceholder) {
    issues.push({
      path: 'sellerTin',
      code: 'INVALID_SELLER_TIN',
      severity: 'error',
      message: sellerCheck.reason ?? 'NPWP penjual tidak boleh 0000000000000000.',
    });
  }

  if (!Array.isArray(batch.invoices) || batch.invoices.length === 0) {
    issues.push({
      path: 'invoices',
      code: 'EMPTY_INVOICES',
      severity: 'error',
      message: 'Batch harus berisi minimal satu Faktur Pajak Keluaran.',
    });
    return issues;
  }

  batch.invoices.forEach((inv, idx) => {
    const p = `invoices[${idx}]`;

    if (!inv.date || !isValidIsoDate(inv.date)) {
      issues.push({
        path: `${p}.date`,
        code: 'INVALID_DATE',
        severity: 'error',
        message: 'Tanggal faktur harus berformat YYYY-MM-DD yang valid di kalender.',
      });
    }

    const invType = inv.type ?? 'Normal';
    if (invType !== 'Normal') {
      issues.push({
        path: `${p}.type`,
        code: 'INVALID_INVOICE_OPT',
        severity: 'error',
        message: 'Jenis Faktur (TaxInvoiceOpt) untuk impor bulk Coretax harus bernilai "Normal".',
      });
    }

    const trxCode = (inv.transactionCode ?? '').trim();
    if (!TRANSACTION_CODES.has(trxCode)) {
      issues.push({
        path: `${p}.transactionCode`,
        code: 'INVALID_TRX_CODE',
        severity: 'error',
        message: 'Kode transaksi harus "01" sampai "10" sesuai referensi DJP.',
      });
    }

    const addInfo = checkTextField(issues, `${p}.additionalInfo`, inv.additionalInfo);
    const facilityStamp = checkTextField(issues, `${p}.facilityStamp`, inv.facilityStamp);
    checkTextField(issues, `${p}.supportingDocument`, inv.supportingDocument);
    checkTextField(issues, `${p}.reference`, inv.reference);

    if (trxCode === '07' || trxCode === '08') {
      const fCode = trxCode as FacilityTrxCode;
      if (!addInfo) {
        issues.push({
          path: `${p}.additionalInfo`,
          code: 'MISSING_ADDITIONAL_INFO',
          severity: 'error',
          message: `Keterangan Tambahan (TD.005xx) wajib diisi untuk kode transaksi ${trxCode}.`,
        });
      } else if (!ADDITIONAL_INFO[fCode].has(addInfo)) {
        issues.push({
          path: `${p}.additionalInfo`,
          code: 'INVALID_ADDITIONAL_INFO',
          severity: 'error',
          message: `Keterangan Tambahan "${addInfo}" tidak terdaftar pada kode transaksi ${trxCode}.`,
        });
      }

      if (!facilityStamp) {
        issues.push({
          path: `${p}.facilityStamp`,
          code: 'MISSING_FACILITY_STAMP',
          severity: 'error',
          message: `Cap Fasilitas (TD.011xx) wajib diisi untuk kode transaksi ${trxCode}.`,
        });
      } else if (!FACILITY_STAMPS[fCode].has(facilityStamp)) {
        issues.push({
          path: `${p}.facilityStamp`,
          code: 'INVALID_FACILITY_STAMP',
          severity: 'error',
          message: `Cap Fasilitas "${facilityStamp}" tidak terdaftar pada kode transaksi ${trxCode}.`,
        });
      }
    } else if (TRANSACTION_CODES.has(trxCode)) {
      if (addInfo) {
        issues.push({
          path: `${p}.additionalInfo`,
          code: 'UNEXPECTED_ADDITIONAL_INFO',
          severity: 'error',
          message: `Keterangan Tambahan hanya boleh diisi untuk kode transaksi 07 atau 08.`,
        });
      }
      if (facilityStamp) {
        issues.push({
          path: `${p}.facilityStamp`,
          code: 'UNEXPECTED_FACILITY_STAMP',
          severity: 'error',
          message: `Cap Fasilitas hanya boleh diisi untuk kode transaksi 07 atau 08.`,
        });
      }
    }

    if (inv.supportingDocumentPeriod && !isValidMonthYear(inv.supportingDocumentPeriod)) {
      issues.push({
        path: `${p}.supportingDocumentPeriod`,
        code: 'INVALID_DOC_PERIOD',
        severity: 'error',
        message: 'Periode dokumen pendukung harus berformat MMYYYY (contoh: 012026).',
      });
    }

    const sellerTkuCheck = validateNitku22(
      inv.sellerIdTku ?? '',
      sellerCheck.valid ? sellerCheck.normalized : undefined,
    );
    if (!sellerTkuCheck.valid) {
      issues.push({
        path: `${p}.sellerIdTku`,
        code: 'INVALID_SELLER_IDTKU',
        severity: 'error',
        message: sellerTkuCheck.reason ?? 'ID TKU Penjual tidak valid.',
      });
    }

    const idType = inv.buyerIdType;
    if (!BUYER_ID_TYPES.has(idType)) {
      issues.push({
        path: `${p}.buyerIdType`,
        code: 'INVALID_BUYER_ID_TYPE',
        severity: 'error',
        message: 'Jenis ID pembeli harus salah satu dari: TIN, National ID, Passport, Other ID.',
      });
    }

    const buyerCountry = (inv.buyerCountry ?? '').trim();
    if (!COUNTRIES.has(buyerCountry)) {
      issues.push({
        path: `${p}.buyerCountry`,
        code: 'INVALID_BUYER_COUNTRY',
        severity: 'error',
        message: `Kode negara pembeli "${buyerCountry}" tidak ada dalam referensi DJP.`,
      });
    }

    const buyerTinCheck = validateNpwp16(inv.buyerTin ?? '');
    const buyerDocNum = checkTextField(issues, `${p}.buyerDocumentNumber`, inv.buyerDocumentNumber);
    const buyerName = checkTextField(issues, `${p}.buyerName`, inv.buyerName);
    const buyerAddr = checkTextField(issues, `${p}.buyerAddress`, inv.buyerAddress);
    const buyerEmail = checkTextField(issues, `${p}.buyerEmail`, inv.buyerEmail);

    if (buyerEmail && !SIMPLE_EMAIL_RE.test(buyerEmail)) {
      issues.push({
        path: `${p}.buyerEmail`,
        code: 'SUSPECT_EMAIL',
        severity: 'warning',
        message: `Format email pembeli "${buyerEmail}" tampak tidak valid.`,
      });
    }

    if (idType === 'TIN') {
      if (!buyerTinCheck.valid || buyerTinCheck.isZeroPlaceholder) {
        issues.push({
          path: `${p}.buyerTin`,
          code: 'INVALID_BUYER_TIN',
          severity: 'error',
          message: 'Untuk jenis ID TIN, NPWP pembeli harus 16 digit valid dan bukan 0000000000000000.',
        });
      }
      const buyerTkuCheck = validateNitku22(inv.buyerIdTku ?? '');
      if (!buyerTkuCheck.valid) {
        issues.push({
          path: `${p}.buyerIdTku`,
          code: 'INVALID_BUYER_IDTKU',
          severity: 'error',
          message: 'Untuk jenis ID TIN, ID TKU pembeli harus 22 digit angka.',
        });
      }
      if (!buyerName) {
        issues.push({
          path: `${p}.buyerName`,
          code: 'EMPTY_BUYER_NAME',
          severity: 'warning',
          message: 'Nama pembeli kosong; Coretax akan mengisinya otomatis dari master data NPWP.',
        });
      }
      if (!buyerAddr) {
        issues.push({
          path: `${p}.buyerAddress`,
          code: 'EMPTY_BUYER_ADDRESS',
          severity: 'warning',
          message: 'Alamat pembeli kosong; Coretax akan mengisinya otomatis dari master data NPWP.',
        });
      }
      if (buyerCountry === 'IND') {
        issues.push({
          path: `${p}.buyerCountry`,
          code: 'COUNTRY_IND_WARNING',
          severity: 'warning',
          message: 'Kode negara "IND" di referensi DJP adalah India. Gunakan "IDN" untuk Indonesia.',
        });
      } else if (COUNTRIES.has(buyerCountry) && buyerCountry !== 'IDN') {
        issues.push({
          path: `${p}.buyerCountry`,
          code: 'NON_IDN_TIN_BUYER',
          severity: 'warning',
          message: `Pembeli ber-NPWP memakai kode negara "${buyerCountry}" alih-alih "IDN".`,
        });
      }
    } else if (BUYER_ID_TYPES.has(idType)) {
      if ((inv.buyerTin ?? '').trim() !== ZERO_NPWP_16) {
        issues.push({
          path: `${p}.buyerTin`,
          code: 'NON_TIN_MUST_USE_ZERO_NPWP',
          severity: 'error',
          message: `Untuk pembeli jenis ID "${idType}", buyerTin harus tepat "${ZERO_NPWP_16}".`,
        });
      }
      if ((inv.buyerIdTku ?? '').trim() !== NON_TIN_BUYER_IDTKU) {
        issues.push({
          path: `${p}.buyerIdTku`,
          code: 'NON_TIN_IDTKU',
          severity: 'error',
          message: `Untuk pembeli jenis ID "${idType}", buyerIdTku harus "${NON_TIN_BUYER_IDTKU}".`,
        });
      }
      if (!buyerDocNum) {
        issues.push({
          path: `${p}.buyerDocumentNumber`,
          code: 'MISSING_BUYER_DOC_NUMBER',
          severity: 'error',
          message: `Nomor dokumen pembeli wajib diisi untuk jenis ID "${idType}".`,
        });
      }
      if (!buyerAddr) {
        issues.push({
          path: `${p}.buyerAddress`,
          code: 'MISSING_BUYER_ADDRESS',
          severity: 'error',
          message: `Alamat pembeli wajib diisi untuk jenis ID "${idType}".`,
        });
      }
      if (!buyerName) {
        issues.push({
          path: `${p}.buyerName`,
          code: idType === 'Passport' ? 'EMPTY_BUYER_NAME' : 'MISSING_BUYER_NAME',
          severity: idType === 'Passport' ? 'warning' : 'error',
          message:
            idType === 'Passport'
              ? 'Nama pembeli Passport kosong.'
              : `Nama pembeli wajib diisi untuk jenis ID "${idType}".`,
        });
      }
    }

    if (!Array.isArray(inv.items) || inv.items.length === 0) {
      issues.push({
        path: `${p}.items`,
        code: 'EMPTY_ITEMS',
        severity: 'error',
        message: 'Faktur Pajak harus memiliki minimal satu baris barang/jasa.',
      });
      return;
    }

    inv.items.forEach((item, itemIdx) => {
      const ip = `${p}.items[${itemIdx}]`;
      if (!GOODS_SERVICES.has(item.kind)) {
        issues.push({
          path: `${ip}.kind`,
          code: 'INVALID_KIND',
          severity: 'error',
          message: 'Jenis barang/jasa (Opt) harus "A" (Barang) atau "B" (Jasa).',
        });
      }

      const itemCode = (item.code ?? '000000').trim();
      if (!isExactDigits(itemCode, 6)) {
        issues.push({
          path: `${ip}.code`,
          code: 'INVALID_ITEM_CODE',
          severity: 'error',
          message: 'Kode barang/jasa harus 6 digit angka (bawaan "000000").',
        });
      }

      const itemName = checkTextField(issues, `${ip}.name`, item.name, 500);
      if (!itemName.trim()) {
        issues.push({
          path: `${ip}.name`,
          code: 'MISSING_ITEM_NAME',
          severity: 'error',
          message: 'Nama barang/jasa wajib diisi.',
        });
      }

      if (!UNITS.has(item.unit)) {
        issues.push({
          path: `${ip}.unit`,
          code: 'INVALID_UNIT',
          severity: 'error',
          message: `Satuan ukur "${item.unit}" tidak ada dalam daftar referensi DJP (UM.0001..UM.0039).`,
        });
      }

      const price = tryParseDecimalToCents(item.price);
      const qty = tryParseDecimalToCents(item.quantity);
      const disc = tryParseDecimalToCents(item.totalDiscount ?? 0);
      const taxBase = tryParseDecimalToCents(item.taxBase);
      const otherTaxBase = tryParseDecimalToCents(item.otherTaxBase);
      const vatRate = tryParseDecimalToCents(item.vatRate);
      const vat = tryParseDecimalToCents(item.vat);
      const stlgRate = tryParseDecimalToCents(item.stlgRate ?? 0);
      const stlg = tryParseDecimalToCents(item.stlg ?? 0);

      const numericChecks: Array<[string, ReturnType<typeof tryParseDecimalToCents>]> = [
        ['price', price],
        ['quantity', qty],
        ['totalDiscount', disc],
        ['taxBase', taxBase],
        ['otherTaxBase', otherTaxBase],
        ['vatRate', vatRate],
        ['vat', vat],
        ['stlgRate', stlgRate],
        ['stlg', stlg],
      ];
      for (const [field, res] of numericChecks) {
        if (!res.ok) {
          issues.push({
            path: `${ip}.${field}`,
            code: res.code,
            severity: 'error',
            message: res.message,
          });
        }
      }

      if (price.ok && qty.ok && disc.ok) {
        const grossCents = (price.cents * qty.cents + 50n) / 100n;
        if (disc.cents > grossCents) {
          issues.push({
            path: `${ip}.totalDiscount`,
            code: 'DISCOUNT_EXCEEDS_GROSS',
            severity: 'error',
            message: 'Total diskon tidak boleh melebihi harga satuan x jumlah.',
          });
        } else if (taxBase.ok) {
          const expectedBase = grossCents - disc.cents;
          if (absBigInt(taxBase.cents - expectedBase) >= ONE_RUPIAH_CENTS) {
            issues.push({
              path: `${ip}.taxBase`,
              code: 'TAX_BASE_MISMATCH',
              severity: 'warning',
              message: `DPP (${centsToXmlString(taxBase.cents)}) berbeda dari harga x jumlah - diskon (${centsToXmlString(expectedBase)}).`,
            });
          }
        }
      }

      if (otherTaxBase.ok && vatRate.ok && vat.ok) {
        const expectedVat = roundRatioToWholeRupiahCents(otherTaxBase.cents, vatRate.cents, 10000n);
        if (absBigInt(vat.cents - expectedVat) >= ONE_RUPIAH_CENTS) {
          const strictTrx = trxCode === '01' || trxCode === '04' || trxCode === '09';
          issues.push({
            path: `${ip}.vat`,
            code: 'VAT_MISMATCH',
            severity: strictTrx ? 'error' : 'warning',
            message: `PPN (${centsToXmlString(vat.cents)}) tidak sama dengan DPP Nilai Lain x tarif PPN (${centsToXmlString(expectedVat)}).`,
          });
        }
      }

      if (trxCode === '04' && taxBase.ok && otherTaxBase.ok && vatRate.ok && vatRate.cents === 1200n) {
        const expected1112 = roundRatioToWholeRupiahCents(taxBase.cents, 11n, 12n);
        if (absBigInt(otherTaxBase.cents - expected1112) >= ONE_RUPIAH_CENTS) {
          issues.push({
            path: `${ip}.otherTaxBase`,
            code: 'PMK131_OTHER_BASE_HINT',
            severity: 'warning',
            message: `Untuk kode transaksi 04 PMK 131/2024 (tarif 12%), DPP Nilai Lain umumnya 11/12 dari DPP (${centsToXmlString(expected1112)}).`,
          });
        }
      }

      if (otherTaxBase.ok && stlgRate.ok && stlg.ok) {
        const expectedStlg = roundRatioToWholeRupiahCents(otherTaxBase.cents, stlgRate.cents, 10000n);
        if (absBigInt(stlg.cents - expectedStlg) >= ONE_RUPIAH_CENTS) {
          issues.push({
            path: `${ip}.stlg`,
            code: 'STLG_MISMATCH',
            severity: 'warning',
            message: `PPnBM (${centsToXmlString(stlg.cents)}) tidak sama dengan DPP Nilai Lain x tarif PPnBM (${centsToXmlString(expectedStlg)}).`,
          });
        }
      }
    });
  });

  return issues;
}

export function validateTaxInvoiceBatch(batch: TaxInvoiceBatch): ValidationResult {
  const issues = validateTaxInvoices(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function formatDecimalInput(val: DecimalInput | undefined, fallback = '0'): string {
  const res = tryParseDecimalToCents(val ?? fallback);
  if (!res.ok) return fallback;
  return res.normalized;
}

export function buildTaxInvoiceXml(batch: TaxInvoiceBatch): string {
  const issues = validateTaxInvoices(batch);
  const errors = issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new CoretaxValidationError(
      `Validasi Faktur Pajak gagal dengan ${errors.length} galat.`,
      issues,
    );
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8" ?>',
    '<TaxInvoiceBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="TaxInvoice.xsd">',
    xmlTag('TIN', batch.sellerTin.trim(), '\t'),
    '\t<ListOfTaxInvoice>',
  ];

  for (const inv of batch.invoices) {
    lines.push('\t\t<TaxInvoice>');
    lines.push(xmlTag('TaxInvoiceDate', inv.date.trim(), '\t\t\t'));
    lines.push(xmlTag('TaxInvoiceOpt', inv.type ?? 'Normal', '\t\t\t'));
    lines.push(xmlTag('TrxCode', inv.transactionCode.trim(), '\t\t\t'));
    lines.push(xmlTag('AddInfo', inv.additionalInfo?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('CustomDoc', inv.supportingDocument?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('CustomDocMonthYear', inv.supportingDocumentPeriod?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('RefDesc', inv.reference?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('FacilityStamp', inv.facilityStamp?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('SellerIDTKU', inv.sellerIdTku.trim(), '\t\t\t'));
    lines.push(xmlTag('BuyerTin', inv.buyerTin.trim(), '\t\t\t'));
    lines.push(xmlTag('BuyerDocument', inv.buyerIdType, '\t\t\t'));
    lines.push(xmlTag('BuyerCountry', inv.buyerCountry.trim(), '\t\t\t'));
    const rawBuyerDocNum = inv.buyerDocumentNumber?.trim() ?? '';
    const buyerDocNum = inv.buyerIdType === 'TIN' && rawBuyerDocNum === '-' ? '' : rawBuyerDocNum;
    lines.push(xmlTag('BuyerDocumentNumber', buyerDocNum, '\t\t\t'));
    lines.push(xmlTag('BuyerName', inv.buyerName?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('BuyerAdress', inv.buyerAddress?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('BuyerEmail', inv.buyerEmail?.trim() ?? '', '\t\t\t'));
    lines.push(xmlTag('BuyerIDTKU', inv.buyerIdTku.trim(), '\t\t\t'));
    lines.push('\t\t\t<ListOfGoodService>');

    for (const item of inv.items) {
      lines.push('\t\t\t\t<GoodService>');
      lines.push(xmlTag('Opt', item.kind, '\t\t\t\t\t'));
      lines.push(xmlTag('Code', (item.code ?? '000000').trim(), '\t\t\t\t\t'));
      lines.push(xmlTag('Name', item.name.trim(), '\t\t\t\t\t'));
      lines.push(xmlTag('Unit', item.unit.trim(), '\t\t\t\t\t'));
      lines.push(xmlTag('Price', formatDecimalInput(item.price), '\t\t\t\t\t'));
      lines.push(xmlTag('Qty', formatDecimalInput(item.quantity), '\t\t\t\t\t'));
      lines.push(xmlTag('TotalDiscount', formatDecimalInput(item.totalDiscount, '0'), '\t\t\t\t\t'));
      lines.push(xmlTag('TaxBase', formatDecimalInput(item.taxBase), '\t\t\t\t\t'));
      lines.push(xmlTag('OtherTaxBase', formatDecimalInput(item.otherTaxBase), '\t\t\t\t\t'));
      lines.push(xmlTag('VATRate', formatDecimalInput(item.vatRate), '\t\t\t\t\t'));
      lines.push(xmlTag('VAT', formatDecimalInput(item.vat), '\t\t\t\t\t'));
      lines.push(xmlTag('STLGRate', formatDecimalInput(item.stlgRate, '0'), '\t\t\t\t\t'));
      lines.push(xmlTag('STLG', formatDecimalInput(item.stlg, '0'), '\t\t\t\t\t'));
      lines.push('\t\t\t\t</GoodService>');
    }

    lines.push('\t\t\t</ListOfGoodService>');
    lines.push('\t\t</TaxInvoice>');
  }

  lines.push('\t</ListOfTaxInvoice>');
  lines.push('</TaxInvoiceBulk>');
  return lines.join('\n');
}

function detectDelimiter(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const semiCount = (line.match(/;/g) ?? []).length;
    const commaCount = (line.match(/,/g) ?? []).length;
    if (semiCount > 0 || commaCount > 0) {
      return semiCount > commaCount ? ';' : ',';
    }
  }
  return ',';
}

function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(clean);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') {
        i += 1;
      }
      row.push(cell.trim());
      if (row.some((c) => c !== '')) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) {
    rows.push(row);
  }
  return rows;
}

function normalizeCsvDate(raw: string, rowLabel: string): string {
  const val = raw.trim();
  if (isValidIsoDate(val)) return val;
  const isoFromDmy = toIsoDateFromDmySlash(val);
  if (isoFromDmy) return isoFromDmy;
  throw new Error(
    `${rowLabel}: tanggal "${val}" ditolak. Gunakan YYYY-MM-DD atau DD/MM/YYYY dua digit (bukan format US M/D/YYYY agar hari dan bulan tidak tertukar).`,
  );
}

function normalizeHeaderKey(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Convert DJP Excel template CSV sheets (`Faktur` + `DetailFaktur`) into a typed `TaxInvoiceBatch`.
 */
export function parseFakturCsvToBatch(
  fakturCsv: string,
  detailCsv: string,
  sellerTin?: string,
): TaxInvoiceBatch {
  const fakturRows = parseCsvRows(fakturCsv);
  const detailRows = parseCsvRows(detailCsv);
  if (fakturRows.length < 2) {
    throw new Error('CSV Faktur harus memiliki header kolom dan minimal satu baris faktur.');
  }
  if (detailRows.length < 2) {
    throw new Error('CSV DetailFaktur harus memiliki header kolom dan minimal satu baris barang/jasa.');
  }

  let detectedSellerTin = sellerTin?.trim() ?? '';
  let fakturScanStart = 0;
  const firstRowNonEmpty = fakturRows[0]!.filter((c) => c.trim() !== '');
  const firstRowJoined = firstRowNonEmpty.join(' ').toLowerCase();
  if (firstRowJoined.includes('npwp penjual') && firstRowNonEmpty.length <= 4) {
    const rawCandidate = firstRowNonEmpty.slice(1).find((c) => c.trim() !== ':') ?? '';
    const candidate = rawCandidate.replace(/['"\s]/g, '');
    if (!detectedSellerTin && candidate) {
      detectedSellerTin = candidate;
    }
    fakturScanStart = 1;
  }

  if (!detectedSellerTin) {
    throw new Error('NPWP Penjual tidak ditemukan di CSV Faktur dan parameter sellerTin tidak diberikan.');
  }

  let fakturHeaderIdx = -1;
  for (let i = fakturScanStart; i < fakturRows.length; i += 1) {
    const normalized = fakturRows[i]!.map(normalizeHeaderKey);
    if (normalized.every((c) => c === '')) continue;
    if (normalized.includes('tanggalfaktur') || normalized.includes('taxinvoicedate')) {
      fakturHeaderIdx = i;
      break;
    }
  }
  if (fakturHeaderIdx === -1) {
    throw new Error('Header kolom CSV Faktur (Tanggal Faktur / TaxInvoiceDate) tidak ditemukan.');
  }

  let detailHeaderIdx = -1;
  for (let i = 0; i < detailRows.length; i += 1) {
    const normalized = detailRows[i]!.map(normalizeHeaderKey);
    if (normalized.every((c) => c === '')) continue;
    if (
      normalized.includes('namabarangjasa') ||
      normalized.includes('hargasatuan') ||
      normalized.includes('barangjasa') ||
      (normalized.includes('price') && normalized.includes('taxbase'))
    ) {
      detailHeaderIdx = i;
      break;
    }
  }
  if (detailHeaderIdx === -1) {
    throw new Error('Header kolom CSV DetailFaktur (Nama Barang/Jasa / Harga Satuan / Barang/Jasa) tidak ditemukan.');
  }

  const fHeaders = fakturRows[fakturHeaderIdx]!.map(normalizeHeaderKey);
  const dHeaders = detailRows[detailHeaderIdx]!.map(normalizeHeaderKey);

  const getCell = (row: string[], headers: string[], ...aliases: string[]): string => {
    for (const alias of aliases) {
      const key = normalizeHeaderKey(alias);
      const idx = headers.indexOf(key);
      if (idx !== -1 && idx < row.length) {
        return row[idx] ?? '';
      }
    }
    return '';
  };

  const isEndOrEmptyRow = (row: string[], rowKey: string): boolean => {
    const firstNonEmpty = row.find((c) => c.trim() !== '')?.trim() ?? '';
    if (!firstNonEmpty) return true;
    return firstNonEmpty.toUpperCase() === 'END' || rowKey.trim().toUpperCase() === 'END';
  };

  let detailDataCount = 0;
  const itemsByFakturRow = new Map<string, TaxInvoiceItem[]>();
  for (let i = detailHeaderIdx + 1; i < detailRows.length; i += 1) {
    const r = detailRows[i]!;
    const rawKey = getCell(r, dHeaders, 'Baris', 'Row', 'NoFaktur', 'InvoiceRow');
    if (isEndOrEmptyRow(r, rawKey)) continue;
    detailDataCount += 1;
    const key = rawKey || String(detailDataCount);
    const item: TaxInvoiceItem = {
      kind: (getCell(r, dHeaders, 'Barang/Jasa', 'Opt', 'Kind') || 'A') as 'A' | 'B',
      code: getCell(r, dHeaders, 'Kode Barang Jasa', 'Code') || '000000',
      name: getCell(r, dHeaders, 'Nama Barang/Jasa', 'Name'),
      unit: getCell(r, dHeaders, 'Nama Satuan Ukur', 'Unit'),
      price: getCell(r, dHeaders, 'Harga Satuan', 'Price'),
      quantity: getCell(r, dHeaders, 'Jumlah Barang Jasa', 'Qty', 'Quantity'),
      totalDiscount: getCell(r, dHeaders, 'Total Diskon', 'TotalDiscount') || '0',
      taxBase: getCell(r, dHeaders, 'DPP', 'TaxBase'),
      otherTaxBase: getCell(r, dHeaders, 'DPP Nilai Lain', 'OtherTaxBase'),
      vatRate: getCell(r, dHeaders, 'Tarif PPN', 'VATRate'),
      vat: getCell(r, dHeaders, 'PPN', 'VAT'),
      stlgRate: getCell(r, dHeaders, 'Tarif PPnBM', 'STLGRate') || '0',
      stlg: getCell(r, dHeaders, 'PPnBM', 'STLG') || '0',
    };
    const arr = itemsByFakturRow.get(key) ?? [];
    arr.push(item);
    itemsByFakturRow.set(key, arr);
  }

  const invoices: TaxInvoice[] = [];
  for (let i = fakturHeaderIdx + 1; i < fakturRows.length; i += 1) {
    const r = fakturRows[i]!;
    const rawRowKey = getCell(r, fHeaders, 'Baris', 'Row', 'NoFaktur', 'InvoiceRow');
    if (isEndOrEmptyRow(r, rawRowKey)) continue;
    const rowKey = rawRowKey || String(invoices.length + 1);
    const rawDate = getCell(r, fHeaders, 'Tanggal Faktur', 'TaxInvoiceDate', 'Date');
    const items = itemsByFakturRow.get(rowKey) ?? [];
    invoices.push({
      date: normalizeCsvDate(rawDate, `Faktur baris ${i + 1}`),
      type: (getCell(r, fHeaders, 'Jenis Faktur', 'TaxInvoiceOpt', 'Type') || 'Normal') as 'Normal',
      transactionCode: getCell(r, fHeaders, 'Kode Transaksi', 'TrxCode', 'TransactionCode'),
      additionalInfo: getCell(r, fHeaders, 'Keterangan Tambahan', 'AddInfo', 'AdditionalInfo'),
      supportingDocument: getCell(r, fHeaders, 'Dokumen Pendukung', 'CustomDoc', 'SupportingDocument'),
      supportingDocumentPeriod: getCell(r, fHeaders, 'Period Dok Pendukung', 'Periode Dok Pendukung', 'CustomDocMonthYear'),
      reference: getCell(r, fHeaders, 'Referensi', 'RefDesc', 'Reference'),
      facilityStamp: getCell(r, fHeaders, 'Cap Fasilitas', 'FacilityStamp'),
      sellerIdTku: getCell(r, fHeaders, 'ID TKU Penjual', 'SellerIDTKU'),
      buyerTin: getCell(r, fHeaders, 'NPWP/NIK Pembeli', 'BuyerTin'),
      buyerIdType: getCell(r, fHeaders, 'Jenis ID Pembeli', 'BuyerDocument', 'BuyerIdType') as TaxInvoice['buyerIdType'],
      buyerCountry: getCell(r, fHeaders, 'Negara Pembeli', 'BuyerCountry'),
      buyerDocumentNumber: getCell(r, fHeaders, 'Nomor Dokumen Pembeli', 'BuyerDocumentNumber'),
      buyerName: getCell(r, fHeaders, 'Nama Pembeli', 'BuyerName'),
      buyerAddress: getCell(r, fHeaders, 'Alamat Pembeli', 'BuyerAdress', 'BuyerAddress'),
      buyerEmail: getCell(r, fHeaders, 'Email Pembeli', 'BuyerEmail'),
      buyerIdTku: getCell(r, fHeaders, 'ID TKU Pembeli', 'BuyerIDTKU'),
      items,
    });
  }

  return { sellerTin: detectedSellerTin, invoices };
}

export function parseTaxInvoiceXml(xml: string): TaxInvoiceBatch {
  const parsed = parseXmlSafe(xml);
  const root = parsed['TaxInvoiceBulk'] as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') {
    throw new Error('Root element <TaxInvoiceBulk> tidak ditemukan.');
  }
  const sellerTin = xmlText(root['TIN']);
  const listContainer = root['ListOfTaxInvoice'] as Record<string, unknown> | undefined;
  const rawInvoices = asArray(listContainer?.['TaxInvoice'] as Record<string, unknown> | Record<string, unknown>[] | undefined);

  const invoices: TaxInvoice[] = rawInvoices.map((inv) => {
    const itemsContainer = inv['ListOfGoodService'] as Record<string, unknown> | undefined;
    const rawItems = asArray(itemsContainer?.['GoodService'] as Record<string, unknown> | Record<string, unknown>[] | undefined);
    const items: TaxInvoiceItem[] = rawItems.map((gs) => ({
      kind: xmlText(gs['Opt']) as 'A' | 'B',
      code: xmlText(gs['Code']),
      name: xmlText(gs['Name']),
      unit: xmlText(gs['Unit']),
      price: xmlText(gs['Price']),
      quantity: xmlText(gs['Qty']),
      totalDiscount: xmlText(gs['TotalDiscount']) || '0',
      taxBase: xmlText(gs['TaxBase']),
      otherTaxBase: xmlText(gs['OtherTaxBase']),
      vatRate: xmlText(gs['VATRate']),
      vat: xmlText(gs['VAT']),
      stlgRate: xmlText(gs['STLGRate']) || '0',
      stlg: xmlText(gs['STLG']) || '0',
    }));

    return {
      date: xmlText(inv['TaxInvoiceDate']),
      type: (xmlText(inv['TaxInvoiceOpt']) || 'Normal') as 'Normal',
      transactionCode: xmlText(inv['TrxCode']),
      additionalInfo: xmlText(inv['AddInfo']),
      supportingDocument: xmlText(inv['CustomDoc']),
      supportingDocumentPeriod: xmlText(inv['CustomDocMonthYear']),
      reference: xmlText(inv['RefDesc']),
      facilityStamp: xmlText(inv['FacilityStamp']),
      sellerIdTku: xmlText(inv['SellerIDTKU']),
      buyerTin: xmlText(inv['BuyerTin']),
      buyerIdType: xmlText(inv['BuyerDocument']) as TaxInvoice['buyerIdType'],
      buyerCountry: xmlText(inv['BuyerCountry']),
      buyerDocumentNumber: xmlText(inv['BuyerDocumentNumber']),
      buyerName: xmlText(inv['BuyerName']),
      buyerAddress: xmlText(inv['BuyerAdress']) || xmlText(inv['BuyerAddress']),
      buyerEmail: xmlText(inv['BuyerEmail']),
      buyerIdTku: xmlText(inv['BuyerIDTKU']),
      items,
    };
  });

  return { sellerTin, invoices };
}
