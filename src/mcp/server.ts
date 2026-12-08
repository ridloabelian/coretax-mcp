import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod/v4';
import { buildBpa1Xml } from '../core/bpa1.js';
import { buildBpnrBulkXml } from '../core/bpnr.js';
import { buildBpuBulkXml } from '../core/bupot-unifikasi.js';
import {
  buildTaxInvoiceXml,
  calculatePpnItem,
  parseFakturCsvToBatch,
  validateTaxInvoiceBatch,
} from '../core/faktur.js';
import {
  convertNpwp15To16,
  validateFakturNumber17,
  validateNitku22,
  validateNpwp16,
} from '../core/identifiers.js';
import { parseAndAuditCoretaxXml } from '../core/parser.js';
import {
  buildBp21Xml,
  buildBpmpXml,
  calculatePph21Daily,
  calculatePph21DecemberReconciliation,
  calculatePph21NonEmployee,
  calculatePph21TerMonthly,
} from '../core/pph21.js';
import { reconcileSptMasaPpn } from '../core/reconcile.js';
import { buildReturXml } from '../core/retur.js';
import { CoretaxValidationError, type CoretaxDocumentType } from '../core/types.js';
import { convertCoretaxXmlToXlsxBuffer, convertDjpXlsxToCoretaxXml } from '../core/xlsx-templates.js';
import {
  ADDITIONAL_INFO,
  BUYER_ID_TYPES,
  COUNTRIES,
  DJP_REFERENCE_SOURCE,
  FACILITY_STAMPS,
  filterReferenceMap,
  GOODS_SERVICES,
  TRANSACTION_CODES,
  UNITS,
} from '../data/djp-reference.js';
import {
  CORETAX_DEADLINES,
  KAP_KJS_CODES,
  TAX_OBJECT_CODES,
} from '../data/tax-codes.js';
import {
  PASAL_17_BRACKETS,
  PTKP_TABLE,
  TER_DAILY_BRACKETS,
  TER_MONTHLY_A,
  TER_MONTHLY_B,
  TER_MONTHLY_C,
} from '../data/ter-rates.js';

export const SERVER_NAME = 'coretax-mcp';
export const SERVER_VERSION = '0.2.0';

export interface CreateServerOptions {
  allowFilesystemPaths?: boolean;
}

const decimalSchema = z.union([z.number(), z.string()]);

const taxInvoiceItemSchema = z.object({
  kind: z.enum(['A', 'B']).describe('A = Barang, B = Jasa'),
  code: z.string().optional().describe('6-digit barang/jasa code (default 000000)'),
  name: z.string(),
  unit: z.string().describe('DJP unit code UM.0001..UM.0039 (e.g. UM.0018 = Unit)'),
  price: decimalSchema,
  quantity: decimalSchema,
  totalDiscount: decimalSchema.optional(),
  taxBase: decimalSchema,
  otherTaxBase: decimalSchema,
  vatRate: decimalSchema,
  vat: decimalSchema,
  stlgRate: decimalSchema.optional(),
  stlg: decimalSchema.optional(),
});

const taxInvoiceSchema = z.object({
  date: z.string().describe('YYYY-MM-DD'),
  type: z.literal('Normal').optional(),
  transactionCode: z.string().describe('01..10'),
  additionalInfo: z.string().optional().describe('TD.005xx required for TrxCode 07 or 08'),
  supportingDocument: z.string().optional(),
  supportingDocumentPeriod: z.string().optional().describe('MMYYYY (e.g. 012026)'),
  reference: z.string().optional(),
  facilityStamp: z.string().optional().describe('TD.011xx required for TrxCode 07 or 08'),
  sellerIdTku: z.string().describe('22-digit NITKU penjual'),
  buyerTin: z.string().describe('16-digit NPWP/NIK pembeli (atau 0000000000000000 jika non-TIN)'),
  buyerIdType: z.enum(['TIN', 'National ID', 'Passport', 'Other ID']),
  buyerCountry: z.string().describe('3-letter DJP country code, e.g. IDN'),
  buyerDocumentNumber: z.string().optional(),
  buyerName: z.string().optional(),
  buyerAddress: z.string().optional(),
  buyerEmail: z.string().optional(),
  buyerIdTku: z.string().describe('22-digit NITKU pembeli untuk TIN, atau 000000 untuk non-TIN'),
  items: z.array(taxInvoiceItemSchema).min(1),
});

function jsonResult(data: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown): CallToolResult {
  if (err instanceof CoretaxValidationError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({ error: err.message, issues: err.issues }, null, 2),
        },
      ],
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
  };
}

export function createCoretaxMcpServer(options: CreateServerOptions = {}): McpServer {
  const allowFilesystemPaths = options.allowFilesystemPaths ?? true;
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerTool(
    'faktur_calculate_ppn',
    {
      title: 'Calculate PPN & DPP Nilai Lain (PMK 131/2024)',
      description:
        'Compute deterministic Indonesian VAT (PPN), DPP Nilai Lain (11/12 under PMK 131/2024), and optional PPnBM (STLG) for a Faktur Pajak line item.',
      inputSchema: {
        price: decimalSchema.describe('Unit price in IDR'),
        quantity: decimalSchema.describe('Item quantity'),
        totalDiscount: decimalSchema.optional().describe('Total line discount in IDR (default 0)'),
        regime: z
          .enum(['pmk131_non_luxury', 'luxury_12', 'custom'])
          .optional()
          .describe('pmk131_non_luxury (11/12 x 12%), luxury_12 (100% x 12%), or custom'),
        customOtherTaxBase: decimalSchema.optional(),
        customVatRate: decimalSchema.optional(),
        stlgRate: decimalSchema.optional().describe('Optional PPnBM rate in percent'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        return jsonResult(calculatePpnItem(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'faktur_validate',
    {
      title: 'Validate Faktur Pajak Keluaran Batch',
      description:
        'Preflight-validate a TaxInvoiceBulk JSON batch against DJP v1.6.1 rules (16-digit TIN, 22-digit NITKU, 07/08 TD codes, VAT/PMK 131 checks, IDN vs IND country check) without throwing.',
      inputSchema: {
        sellerTin: z.string().describe('16-digit NPWP penjual'),
        invoices: z.array(taxInvoiceSchema).min(1),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        return jsonResult(validateTaxInvoiceBatch(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'faktur_generate_xml',
    {
      title: 'Generate Coretax TaxInvoiceBulk XML',
      description:
        'Validate and generate DJP Coretax TaxInvoiceBulk XML (Sample Faktur PK Template v1.4/v1.6.1 parity) from either structured JSON or paired DJP CSV sheets (Faktur + DetailFaktur).',
      inputSchema: {
        sellerTin: z.string().optional().describe('16-digit NPWP penjual (required for JSON; optional for CSV if NPWP Penjual row present)'),
        invoices: z.array(taxInvoiceSchema).optional().describe('Structured invoices (use instead of CSV)'),
        fakturCsv: z.string().optional().describe('CSV contents of DJP Faktur sheet'),
        detailCsv: z.string().optional().describe('CSV contents of DJP DetailFaktur sheet'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        const batch =
          args.fakturCsv && args.detailCsv
            ? parseFakturCsvToBatch(args.fakturCsv, args.detailCsv, args.sellerTin)
            : {
                sellerTin: args.sellerTin ?? '',
                invoices: args.invoices ?? [],
              };
        const validation = validateTaxInvoiceBatch(batch);
        const xml = buildTaxInvoiceXml(batch);
        return jsonResult({
          valid: true,
          invoiceCount: batch.invoices.length,
          warnings: validation.warnings,
          xml,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'retur_generate_xml',
    {
      title: 'Generate Coretax InputTaxInvoiceReturn XML',
      description:
        'Validate and generate Coretax Retur Faktur Pajak Masukan (InputTaxInvoiceReturn) XML with 17-digit invoice check, DD-MM-YYYY date formatting, and automatic footer total calculation.',
      inputSchema: {
        buyerTin: z.string().describe('16-digit NPWP pembeli/pembuat retur'),
        returns: z
          .array(
            z.object({
              invoiceNumber: z.string().describe('17-digit Nomor Faktur Pajak'),
              sellerTin: z.string().describe('16-digit NPWP penjual'),
              returnDate: z.string().describe('YYYY-MM-DD or DD-MM-YYYY'),
              returnTaxBase: decimalSchema.optional(),
              returnOtherTaxBase: decimalSchema.optional(),
              returnVat: decimalSchema.optional(),
              returnStlg: decimalSchema.optional(),
              rows: z
                .array(
                  z.object({
                    type: z.enum(['A', 'B']).optional(),
                    name: z.string(),
                    code: z.string().optional(),
                    quantity: decimalSchema,
                    unit: z.string(),
                    unitPrice: decimalSchema,
                    stlgRate: decimalSchema.optional(),
                    returnQuantity: decimalSchema,
                    returnDiscount: decimalSchema.optional(),
                    returnTaxBase: decimalSchema.optional(),
                    returnOtherTaxBase: decimalSchema.optional(),
                    useOtherTaxBase: z.boolean().optional(),
                    returnVat: decimalSchema.optional(),
                    returnStlg: decimalSchema.optional(),
                  }),
                )
                .min(1),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        const xml = buildReturXml(args);
        return jsonResult({
          valid: true,
          returnCount: args.returns.length,
          xml,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'bupot_unifikasi_generate_xml',
    {
      title: 'Generate Coretax e-Bupot Unifikasi (BpuBulk) XML',
      description:
        'Validate and generate Coretax e-Bupot Unifikasi (BpuBulk) XML for PPh 4(2), 15, 22, 23 with 22-digit NITKU, NN-NNN-NN tax object code, SP2DNumber xsi:nil handling, and withholding period validation.',
      inputSchema: {
        tin: z.string().describe('16-digit NPWP pemotong'),
        slips: z
          .array(
            z.object({
              taxPeriodMonth: z.number().int().min(1).max(12),
              taxPeriodYear: z.number().int().min(2024).max(2100),
              counterpartTin: z.string().describe('16-digit NPWP/NIK penerima penghasilan'),
              recipientIdTku: z.string().describe('22-digit NITKU penerima penghasilan'),
              taxCertificate: z.string().optional().describe('N/A, TaxExAr22, TaxExAr23, TaxExIntDep, TaxExIntPhtb, DTP, PP23, ETC'),
              taxObjectCode: z.string().describe('NN-NNN-NN, e.g. 24-104-01 or 28-403-02'),
              taxBase: decimalSchema,
              rate: decimalSchema.describe('Tariff percentage (e.g. 2 or 10)'),
              document: z.string().describe('e.g. CommercialInvoice, TaxInvoice, Contract, PaymentProof, Other'),
              documentNumber: z.string(),
              documentDate: z.string().describe('YYYY-MM-DD'),
              withholderIdTku: z.string().describe('22-digit NITKU pemotong'),
              govTreasurerOpt: z.enum(['N/A', 'Imprest', 'Direct']).optional(),
              sp2dNumber: z.string().nullable().optional(),
              withholdingDate: z.string().describe('YYYY-MM-DD'),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        return jsonResult(buildBpuBulkXml(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'pph21_calculate',
    {
      title: 'Calculate Indonesian PPh 21 (PP 58/2023 TER, Pasal 17, Non-Employee, Daily)',
      description:
        'Exact integer/BigInt Indonesian PPh 21 calculator covering monthly TER (A/B/C + optional gross-up), December annual reconciliation (PMK 168/2023), non-employees (50% bruto x Pasal 17), and daily workers.',
      inputSchema: {
        mode: z.enum(['ter_monthly', 'december_reconciliation', 'non_employee', 'daily']),
        grossMonthly: z.number().int().nonnegative().optional(),
        thrOrBonus: z.number().int().nonnegative().optional(),
        grossUp: z.boolean().optional(),
        ptkpStatus: z.string().optional().describe('TK/0..TK/3, K/0..K/3'),
        annualGross: z.number().int().nonnegative().optional(),
        withheldJanNov: z.number().int().nonnegative().optional(),
        pensionAnnual: z.number().int().nonnegative().optional(),
        zakatAnnual: z.number().int().nonnegative().optional(),
        monthsWorked: z.number().int().min(1).max(12).optional(),
        gross: z.number().int().nonnegative().optional().describe('Gross IDR for non_employee or daily mode'),
        days: z.number().int().min(1).optional().describe('Number of paid days for daily mode'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        if (args.mode === 'ter_monthly') {
          if (args.grossMonthly === undefined || !args.ptkpStatus) {
            throw new Error('Mode ter_monthly wajib mengisi grossMonthly dan ptkpStatus.');
          }
          return jsonResult(
            calculatePph21TerMonthly({
              grossMonthly: args.grossMonthly,
              ptkpStatus: args.ptkpStatus,
              thrOrBonus: args.thrOrBonus,
              grossUp: args.grossUp,
            }),
          );
        }
        if (args.mode === 'december_reconciliation') {
          if (args.annualGross === undefined || !args.ptkpStatus || args.withheldJanNov === undefined) {
            throw new Error('Mode december_reconciliation wajib mengisi annualGross, ptkpStatus, dan withheldJanNov.');
          }
          return jsonResult(
            calculatePph21DecemberReconciliation({
              annualGross: args.annualGross,
              ptkpStatus: args.ptkpStatus,
              withheldJanNov: args.withheldJanNov,
              pensionAnnual: args.pensionAnnual,
              zakatAnnual: args.zakatAnnual,
              monthsWorked: args.monthsWorked,
            }),
          );
        }
        if (args.mode === 'non_employee') {
          if (args.gross === undefined) {
            throw new Error('Mode non_employee wajib mengisi gross.');
          }
          return jsonResult(calculatePph21NonEmployee(args.gross));
        }
        if (args.gross === undefined || args.days === undefined) {
          throw new Error('Mode daily wajib mengisi gross dan days.');
        }
        return jsonResult(calculatePph21Daily(args.gross, args.days));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'pph21_bpmp_generate_xml',
    {
      title: 'Generate Coretax PPh 21 Bulanan Pegawai Tetap (MmPayrollBulk / BPMP) XML',
      description:
        'Generate and validate Coretax MmPayrollBulk (BPMP) XML for permanent employees. Automatically resolves PP 58/2023 TER rate when rate is omitted.',
      inputSchema: {
        tin: z.string().describe('16-digit NPWP pemotong'),
        autoCalculateTer: z.boolean().optional().describe('Auto-resolve statutory TER rate from PP 58/2023 (default true)'),
        slips: z
          .array(
            z.object({
              taxPeriodMonth: z.number().int().min(1).max(12),
              taxPeriodYear: z.number().int().min(2024).max(2100),
              counterpartOpt: z.enum(['Resident', 'Foreign']).optional(),
              counterpartPassport: z.string().nullable().optional(),
              counterpartTin: z.string().describe('16-digit NIK/NPWP pegawai'),
              ptkpStatus: z.string().describe('TK/0..TK/3, K/0..K/3'),
              position: z.string(),
              taxCertificate: z.string().optional().describe('N/A, DTP, ETC, SKB, TaxExAr21'),
              taxObjectCode: z.string().optional().describe('Default 21-100-01'),
              gross: decimalSchema,
              rate: decimalSchema.optional().describe('Optional percentage; computed automatically if omitted'),
              idTku: z.string().describe('22-digit NITKU pemotong'),
              withholdingDate: z.string().describe('YYYY-MM-DD'),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        return jsonResult(buildBpmpXml(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'pph21_bp21_generate_xml',
    {
      title: 'Generate Coretax PPh 21/26 Bukan Pegawai & Tidak Tetap (Bp21Bulk) XML',
      description:
        'Generate and validate Coretax Bp21Bulk XML for freelancers, experts, daily workers, and non-permanent employees.',
      inputSchema: {
        tin: z.string().describe('16-digit NPWP pemotong'),
        slips: z
          .array(
            z.object({
              taxPeriodMonth: z.number().int().min(1).max(12),
              taxPeriodYear: z.number().int().min(2024).max(2100),
              counterpartTin: z.string(),
              recipientIdTku: z.string(),
              ptkpStatus: z.string(),
              taxCertificate: z.string().optional(),
              taxObjectCode: z.string().describe('e.g. 21-100-07 for freelancer/tenaga ahli'),
              gross: decimalSchema,
              deemed: decimalSchema.optional().describe('DPP % (default 50 for non-employee, 100 for monthly temp)'),
              rate: decimalSchema,
              document: z.string(),
              documentNumber: z.string(),
              documentDate: z.string().describe('YYYY-MM-DD'),
              withholderIdTku: z.string(),
              withholdingDate: z.string().describe('YYYY-MM-DD'),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        return jsonResult(buildBp21Xml(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'bupot_bpnr_generate_xml',
    {
      title: 'Generate Coretax e-Bupot PPh 26 / Non-Resident (BpnrBulk) XML',
      description:
        'Validate and generate Coretax BpnrBulk XML for PPh Pasal 26 payments to non-residents (foreign SaaS, royalties, interest, services) with SKD/COD treaty validation and non-IDN country checks.',
      inputSchema: {
        tin: z.string().describe('16-digit NPWP pemotong'),
        slips: z
          .array(
            z.object({
              taxPeriodMonth: z.number().int().min(1).max(12),
              taxPeriodYear: z.number().int().min(2024).max(2100),
              counterpartTin: z.string().describe('Foreign TIN / tax ID of non-resident recipient'),
              counterpartReceiptNumber: z.string().nullable().optional().describe('Required when taxCertificate is COD (SKD receipt number)'),
              counterpartName: z.string(),
              counterpartCountry: z.string().describe('3-letter DJP country code (must NOT be IDN)'),
              counterpartAddress: z.string(),
              counterpartDob: z.string().nullable().optional().describe('YYYY-MM-DD or null'),
              counterpartBirthCity: z.string().nullable().optional(),
              counterpartPassport: z.string().nullable().optional(),
              counterpartKitas: z.string().nullable().optional(),
              taxCertificate: z.enum(['N/A', 'COD', 'DTP', 'ETC']).optional(),
              taxObjectCode: z.string().describe('e.g. 27-104-01 or 27-103-01'),
              grossIncome: decimalSchema,
              deemed: decimalSchema.optional().describe('Deemed % (default 100)'),
              rate: decimalSchema.describe('Tariff % (e.g. 20 statutory or treaty rate)'),
              document: z.string(),
              documentNumber: z.string(),
              documentDate: z.string().describe('YYYY-MM-DD'),
              govTreasurerOpt: z.enum(['N/A', 'Imprest', 'Direct']).optional(),
              sp2dNumber: z.string().nullable().optional(),
              withholdingDate: z.string().describe('YYYY-MM-DD'),
              withholderIdTku: z.string().describe('22-digit NITKU pemotong'),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        return jsonResult(buildBpnrBulkXml(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'pph21_bpa1_generate_xml',
    {
      title: 'Generate Coretax BPA1 Annual Permanent Employee (A1Bulk) XML',
      description:
        'Generate and validate Coretax A1Bulk (BPA1, replacing 1721-A1) XML for final-period / December / resigning permanent employees with full Pasal 17 reconciliation summary.',
      inputSchema: {
        tin: z.string().describe('16-digit NPWP pemotong'),
        slips: z
          .array(
            z.object({
              workForSecondEmployer: z.enum(['Yes', 'No']).optional(),
              taxPeriodMonthStart: z.number().int().min(1).max(12),
              taxPeriodMonthEnd: z.number().int().min(1).max(12),
              taxPeriodYear: z.number().int().min(2024).max(2100),
              counterpartOpt: z.enum(['Resident', 'Foreign']).optional(),
              counterpartPassport: z.string().nullable().optional(),
              counterpartTin: z.string().describe('16-digit NIK/NPWP pegawai'),
              ptkpStatus: z.string().describe('TK/0..TK/3, K/0..K/3'),
              statusOfWithholding: z.enum(['FullYear', 'PartialYear', 'Annualized']).optional(),
              position: z.string(),
              taxObjectCode: z.string().optional().describe('Default 21-100-01'),
              numberOfMonths: z.number().int().min(0).max(12).optional(),
              salaryPensionJhtTht: decimalSchema,
              grossUpOpt: z.enum(['Yes', 'No']).optional(),
              incomeTaxBenefit: decimalSchema.optional(),
              otherBenefit: decimalSchema.optional(),
              honorarium: decimalSchema.optional(),
              insurancePaidByEmployer: decimalSchema.optional(),
              natura: decimalSchema.optional(),
              tantiemBonusThr: decimalSchema.optional(),
              pensionContributionJhtThtFee: decimalSchema.optional(),
              zakat: decimalSchema.optional(),
              prevWhTaxSlip: z.string().nullable().optional(),
              taxCertificate: z.string().optional(),
              article21IncomeTax: decimalSchema.describe('Prior PPh 21 withheld in Jan-Nov'),
              idTku: z.string().describe('22-digit NITKU pemotong'),
              withholdingDate: z.string().describe('YYYY-MM-DD'),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (args) => {
      try {
        return jsonResult(buildBpa1Xml(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'coretax_xlsx_to_xml',
    {
      title: 'Convert DJP Coretax Excel (.xlsx) to Validated XML',
      description:
        'Convert an Excel (.xlsx) workbook in DJP template layout into validated Coretax XML without external dependencies. Accepts base64 everywhere; local filePath is enabled in stdio/CLI mode (or HTTP with CORETAX_HTTP_ALLOW_FS=1).',
      inputSchema: {
        filePath: z.string().optional().describe('Path to local .xlsx file (stdio/CLI mode)'),
        base64: z.string().optional().describe('Base64-encoded .xlsx workbook bytes'),
        documentType: z
          .enum([
            'auto',
            'TaxInvoiceBulk',
            'InputTaxInvoiceReturn',
            'BpuBulk',
            'BpnrBulk',
            'MmPayrollBulk',
            'Bp21Bulk',
            'A1Bulk',
          ])
          .optional(),
        tin: z.string().optional().describe('Optional 16-digit NPWP override if missing in row 1'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        let buf: Buffer;
        if (args.base64) {
          buf = Buffer.from(args.base64, 'base64');
        } else if (args.filePath) {
          if (!allowFilesystemPaths) {
            throw new Error(
              'Filesystem filePath is disabled in remote HTTP mode; provide base64-encoded .xlsx instead.',
            );
          }
          buf = await fs.readFile(path.resolve(args.filePath));
        } else {
          throw new Error('Provide either base64 or filePath.');
        }
        return jsonResult(
          await convertDjpXlsxToCoretaxXml(buf, {
            documentType: args.documentType as 'auto' | CoretaxDocumentType | undefined,
            tin: args.tin,
          }),
        );
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'coretax_xml_to_xlsx',
    {
      title: 'Export Coretax XML to DJP-Aligned Excel (.xlsx)',
      description:
        'Convert any validated Coretax XML (all 7 root schemas) into a multi-sheet .xlsx workbook preserving leading zeros on TIN/NITKU/InvoiceNumber. Returns base64 and optionally writes to outputPath in stdio/CLI mode.',
      inputSchema: {
        xml: z.string().describe('Coretax XML string'),
        outputPath: z.string().optional().describe('Optional local output .xlsx path (stdio/CLI mode)'),
        includeBase64: z.boolean().optional().describe('Include base64 bytes in output (default true when outputPath omitted)'),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (args) => {
      try {
        const res = await convertCoretaxXmlToXlsxBuffer(args.xml);
        let writtenPath: string | undefined;
        if (args.outputPath) {
          if (!allowFilesystemPaths) {
            throw new Error(
              'Filesystem outputPath is disabled in remote HTTP mode; omit outputPath and read base64 instead.',
            );
          }
          writtenPath = path.resolve(args.outputPath);
          await fs.writeFile(writtenPath, res.buffer);
        }
        const includeBase64 = args.includeBase64 ?? !args.outputPath;
        return jsonResult({
          documentType: res.documentType,
          sheetNames: res.sheetNames,
          rowCount: res.rowCount,
          byteLength: res.buffer.byteLength,
          ...(writtenPath ? { outputPath: writtenPath } : {}),
          ...(includeBase64 ? { base64: res.buffer.toString('base64') } : {}),
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'coretax_parse_and_audit_xml',
    {
      title: 'Parse and Audit Coretax XML',
      description:
        'Safely parse any Coretax XML (TaxInvoiceBulk, InputTaxInvoiceReturn, BpuBulk, BpnrBulk, MmPayrollBulk, Bp21Bulk, A1Bulk), reject XXE/DOCTYPE payloads, preserve leading zeros, and run full domain preflight validation.',
      inputSchema: {
        xml: z.string().describe('Raw XML content'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        return jsonResult(parseAndAuditCoretaxXml(args.xml));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'spt_ppn_reconcile',
    {
      title: 'Reconcile SPT Masa PPN (Output vs Input vs Retur)',
      description:
        'Reconcile SPT Masa PPN Kurang/Lebih Bayar from TaxInvoiceBulk and InputTaxInvoiceReturn XML files (or manual summaries). Automatically excludes collector (02/03), not-collected (07), and exempt (08) output VAT from own payable VAT.',
      inputSchema: {
        outputInvoicesXml: z.array(z.string()).optional(),
        inputInvoicesXml: z.array(z.string()).optional(),
        outputReturnsXml: z.array(z.string()).optional(),
        inputReturnsXml: z.array(z.string()).optional(),
        manualOutputEntries: z
          .array(
            z.object({
              reference: z.string().optional(),
              trxCode: z.string().optional(),
              taxBase: decimalSchema,
              vat: decimalSchema,
              stlg: decimalSchema.optional(),
            }),
          )
          .optional(),
        manualInputEntries: z
          .array(
            z.object({
              reference: z.string().optional(),
              trxCode: z.string().optional(),
              taxBase: decimalSchema,
              vat: decimalSchema,
              creditable: z.boolean().optional(),
            }),
          )
          .optional(),
        priorPeriodCompensation: decimalSchema.optional(),
        taxPrepayments: decimalSchema.optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        return jsonResult(reconcileSptMasaPpn(args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'coretax_validate_identifier',
    {
      title: 'Validate & Convert Coretax Identifiers (NPWP, NIK, NITKU, 17-digit Faktur)',
      description:
        'Validate 16-digit NPWP/NIK, 22-digit NITKU prefix matching, 17-digit PER-11/PJ/2025 Faktur number, or convert legacy 15-digit NPWP (refusing invalid zero-prefixing for resident individuals).',
      inputSchema: {
        type: z.enum(['npwp16', 'npwp15_to_16', 'nitku22', 'faktur17']),
        value: z.string(),
        taxpayerKind: z
          .enum(['entity', 'resident_individual', 'non_resident', 'government'])
          .optional()
          .describe('Required for npwp15_to_16'),
        expectedTin16: z.string().optional().describe('Optional 16-digit TIN prefix check for nitku22'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        if (args.type === 'npwp16') {
          return jsonResult(validateNpwp16(args.value));
        }
        if (args.type === 'npwp15_to_16') {
          if (!args.taxpayerKind) {
            throw new Error('taxpayerKind wajib diisi untuk konversi npwp15_to_16.');
          }
          return jsonResult(convertNpwp15To16(args.value, args.taxpayerKind));
        }
        if (args.type === 'nitku22') {
          return jsonResult(validateNitku22(args.value, args.expectedTin16));
        }
        return jsonResult(validateFakturNumber17(args.value));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    'coretax_lookup_reference',
    {
      title: 'Lookup Official DJP Coretax Reference Codes & Deadlines',
      description:
        'Search DJP v1.6.1 reference codes (transaction codes, UM units, countries, TD.005xx additionalInfo, TD.011xx facilityStamps), Bupot TaxObjectCodes (NN-NNN-NN), KAP-KJS payment codes, and Coretax statutory deadlines.',
      inputSchema: {
        category: z.enum([
          'transaction_codes',
          'units',
          'buyer_id_types',
          'goods_services',
          'countries',
          'additional_info',
          'facility_stamps',
          'tax_object_codes',
          'kap_kjs',
          'deadlines',
          'all',
        ]),
        trxCode: z.enum(['07', '08']).optional().describe('Required scope for additional_info / facility_stamps (defaults to both)'),
        query: z.string().optional().describe('Optional case-insensitive filter keyword or code'),
        limit: z.number().int().min(1).max(300).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const q = args.query?.trim().toLowerCase() ?? '';
        const limit = args.limit ?? 100;
        const cat = args.category;

        if (cat === 'transaction_codes') {
          return jsonResult({ source: DJP_REFERENCE_SOURCE, items: filterReferenceMap('transaction_codes', TRANSACTION_CODES, q, limit) });
        }
        if (cat === 'units') {
          return jsonResult({ source: DJP_REFERENCE_SOURCE, items: filterReferenceMap('units', UNITS, q, limit) });
        }
        if (cat === 'buyer_id_types') {
          return jsonResult({ source: DJP_REFERENCE_SOURCE, items: filterReferenceMap('buyer_id_types', BUYER_ID_TYPES, q, limit) });
        }
        if (cat === 'goods_services') {
          return jsonResult({ source: DJP_REFERENCE_SOURCE, items: filterReferenceMap('goods_services', GOODS_SERVICES, q, limit) });
        }
        if (cat === 'countries') {
          return jsonResult({ source: DJP_REFERENCE_SOURCE, items: filterReferenceMap('countries', COUNTRIES, q, limit) });
        }
        if (cat === 'additional_info') {
          const scopes = args.trxCode ? [args.trxCode] : (['07', '08'] as const);
          const items = scopes.flatMap((s) =>
            filterReferenceMap(`additional_info:${s}`, ADDITIONAL_INFO[s], q, limit),
          );
          return jsonResult({ source: DJP_REFERENCE_SOURCE, items });
        }
        if (cat === 'facility_stamps') {
          const scopes = args.trxCode ? [args.trxCode] : (['07', '08'] as const);
          const items = scopes.flatMap((s) =>
            filterReferenceMap(`facility_stamps:${s}`, FACILITY_STAMPS[s], q, limit),
          );
          return jsonResult({ source: DJP_REFERENCE_SOURCE, items });
        }
        if (cat === 'tax_object_codes') {
          const items = TAX_OBJECT_CODES.filter(
            (x) =>
              !q ||
              x.code.toLowerCase().includes(q) ||
              x.article.toLowerCase().includes(q) ||
              x.name.toLowerCase().includes(q),
          ).slice(0, limit);
          return jsonResult({ items });
        }
        if (cat === 'kap_kjs') {
          const items = KAP_KJS_CODES.filter(
            (x) =>
              !q ||
              x.code.toLowerCase().includes(q) ||
              x.taxType.toLowerCase().includes(q) ||
              x.description.toLowerCase().includes(q),
          ).slice(0, limit);
          return jsonResult({ items });
        }
        if (cat === 'deadlines') {
          const items = CORETAX_DEADLINES.filter(
            (x) =>
              !q ||
              x.obligation.toLowerCase().includes(q) ||
              x.legalBasis.toLowerCase().includes(q) ||
              x.notes.toLowerCase().includes(q),
          ).slice(0, limit);
          return jsonResult({ items });
        }

        // 'all' summary
        return jsonResult({
          source: DJP_REFERENCE_SOURCE,
          counts: {
            transactionCodes: TRANSACTION_CODES.size,
            units: UNITS.size,
            countries: COUNTRIES.size,
            buyerIdTypes: BUYER_ID_TYPES.size,
            additionalInfo07: ADDITIONAL_INFO['07'].size,
            additionalInfo08: ADDITIONAL_INFO['08'].size,
            facilityStamps07: FACILITY_STAMPS['07'].size,
            facilityStamps08: FACILITY_STAMPS['08'].size,
            taxObjectCodes: TAX_OBJECT_CODES.length,
            kapKjsCodes: KAP_KJS_CODES.length,
            deadlines: CORETAX_DEADLINES.length,
          },
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  // MCP Resources
  server.registerResource(
    'coretax-deadlines',
    'coretax://reference/deadlines',
    {
      title: 'Indonesian Coretax Statutory Deadlines',
      description: 'Filing, deposit, e-Faktur approval, and billing validity deadlines under PMK 81/2024, PER-11/PJ/2025, PER-3/PJ/2026, PER-8/PJ/2026, PER-12/PJ/2026.',
      mimeType: 'application/json',
    },
    async (): Promise<ReadResourceResult> => ({
      contents: [
        {
          uri: 'coretax://reference/deadlines',
          mimeType: 'application/json',
          text: JSON.stringify(CORETAX_DEADLINES, null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    'coretax-faktur-rules',
    'coretax://reference/faktur-rules',
    {
      title: 'Coretax e-Faktur XML Schema & Field Rules',
      description: 'Official field mapping, PMK 131/2024 11/12 OtherTaxBase rules, non-TIN rules, and DJP v1.6.1 code tables.',
      mimeType: 'application/json',
    },
    async (): Promise<ReadResourceResult> => ({
      contents: [
        {
          uri: 'coretax://reference/faktur-rules',
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              source: DJP_REFERENCE_SOURCE,
              xmlGotchas: [
                'BuyerAdress uses single "d" in official TaxInvoiceBulk XML.',
                'ReturnDate in InputTaxInvoiceReturn uses DD-MM-YYYY, whereas TaxInvoiceDate / DocumentDate / WithholdingDate use YYYY-MM-DD.',
                'Empty SP2DNumber (BpuBulk) and CounterpartPassport (MmPayrollBulk) use xsi:nil="true".',
                'IND in DJP country codes is India; IDN is Indonesia.',
                'For TrxCode 04 non-luxury under PMK 131/2024, OtherTaxBase = round(TaxBase * 11 / 12) and VATRate = 12.',
              ],
              transactionCodes: Object.fromEntries(TRANSACTION_CODES),
              buyerIdTypes: Object.fromEntries(BUYER_ID_TYPES),
              units: Object.fromEntries(UNITS),
            },
            null,
            2,
          ),
        },
      ],
    }),
  );

  server.registerResource(
    'coretax-ter-tables',
    'coretax://reference/ter-tables',
    {
      title: 'PP 58/2023 PPh 21 TER & Pasal 17 Statutory Tables',
      description: 'Complete PTKP mapping, TER Category A/B/C monthly tables, daily TER, and Pasal 17 UU HPP brackets.',
      mimeType: 'application/json',
    },
    async (): Promise<ReadResourceResult> => ({
      contents: [
        {
          uri: 'coretax://reference/ter-tables',
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              ptkp: PTKP_TABLE,
              terMonthlyA: TER_MONTHLY_A,
              terMonthlyB: TER_MONTHLY_B,
              terMonthlyC: TER_MONTHLY_C,
              terDaily: TER_DAILY_BRACKETS,
              pasal17: PASAL_17_BRACKETS,
            },
            null,
            2,
          ),
        },
      ],
    }),
  );

  return server;
}
