export type ValidationSeverity = 'error' | 'warning';

export interface ValidationIssue {
  path: string;
  code: string;
  severity: ValidationSeverity;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export class CoretaxValidationError extends Error {
  readonly issues: ValidationIssue[];

  constructor(message: string, issues: ValidationIssue[]) {
    super(message);
    this.name = 'CoretaxValidationError';
    this.issues = issues;
  }
}

export type DecimalInput = number | string;

export interface TaxInvoiceItem {
  kind: 'A' | 'B';
  code?: string;
  name: string;
  unit: string;
  price: DecimalInput;
  quantity: DecimalInput;
  totalDiscount?: DecimalInput;
  taxBase: DecimalInput;
  otherTaxBase: DecimalInput;
  vatRate: DecimalInput;
  vat: DecimalInput;
  stlgRate?: DecimalInput;
  stlg?: DecimalInput;
}

export interface TaxInvoice {
  date: string;
  type?: 'Normal';
  transactionCode: string;
  additionalInfo?: string;
  supportingDocument?: string;
  supportingDocumentPeriod?: string;
  reference?: string;
  facilityStamp?: string;
  sellerIdTku: string;
  buyerTin: string;
  buyerIdType: 'TIN' | 'National ID' | 'Passport' | 'Other ID';
  buyerCountry: string;
  buyerDocumentNumber?: string;
  buyerName?: string;
  buyerAddress?: string;
  buyerEmail?: string;
  buyerIdTku: string;
  items: TaxInvoiceItem[];
}

export interface TaxInvoiceBatch {
  sellerTin: string;
  invoices: TaxInvoice[];
}

export interface ReturItemRow {
  type?: 'A' | 'B';
  name: string;
  code?: string;
  quantity: DecimalInput;
  unit: string;
  unitPrice: DecimalInput;
  stlgRate?: DecimalInput;
  returnQuantity: DecimalInput;
  returnDiscount?: DecimalInput;
  returnTaxBase?: DecimalInput;
  returnOtherTaxBase?: DecimalInput;
  useOtherTaxBase?: boolean;
  returnVat?: DecimalInput;
  returnStlg?: DecimalInput;
}

export interface ReturDocument {
  invoiceNumber: string;
  sellerTin: string;
  returnDate: string;
  returnTaxBase?: DecimalInput;
  returnOtherTaxBase?: DecimalInput;
  returnVat?: DecimalInput;
  returnStlg?: DecimalInput;
  footer?: {
    returnTaxBaseTotal?: DecimalInput;
    returnOtherTaxBaseTotal?: DecimalInput;
    returnVatTotal?: DecimalInput;
    returnStlgTotal?: DecimalInput;
  };
  rows: ReturItemRow[];
}

export interface ReturBatch {
  buyerTin: string;
  returns: ReturDocument[];
}

export interface BpuEntry {
  taxPeriodMonth: number;
  taxPeriodYear: number;
  counterpartTin: string;
  recipientIdTku: string;
  taxCertificate?: string;
  taxObjectCode: string;
  taxBase: DecimalInput;
  rate: DecimalInput;
  document: string;
  documentNumber: string;
  documentDate: string;
  withholderIdTku: string;
  govTreasurerOpt?: 'N/A' | 'Imprest' | 'Direct';
  sp2dNumber?: string | null;
  withholdingDate: string;
}

export interface BpuBatch {
  tin: string;
  slips: BpuEntry[];
}

export interface BpmpEntry {
  taxPeriodMonth: number;
  taxPeriodYear: number;
  counterpartOpt?: 'Resident' | 'Foreign';
  counterpartPassport?: string | null;
  counterpartTin: string;
  ptkpStatus: string;
  position: string;
  taxCertificate?: string;
  taxObjectCode?: string;
  gross: DecimalInput;
  rate?: DecimalInput;
  idTku: string;
  withholdingDate: string;
}

export interface BpmpBatch {
  tin: string;
  autoCalculateTer?: boolean;
  slips: BpmpEntry[];
}

export interface Bp21Entry {
  taxPeriodMonth: number;
  taxPeriodYear: number;
  counterpartTin: string;
  recipientIdTku: string;
  ptkpStatus: string;
  taxCertificate?: string;
  taxObjectCode: string;
  gross: DecimalInput;
  deemed?: DecimalInput;
  rate: DecimalInput;
  document: string;
  documentNumber: string;
  documentDate: string;
  withholderIdTku: string;
  withholdingDate: string;
}

export interface Bp21Batch {
  tin: string;
  slips: Bp21Entry[];
}

export interface Bpa1Entry {
  workForSecondEmployer?: 'Yes' | 'No';
  taxPeriodMonthStart: number;
  taxPeriodMonthEnd: number;
  taxPeriodYear: number;
  counterpartOpt?: 'Resident' | 'Foreign';
  counterpartPassport?: string | null;
  counterpartTin: string;
  ptkpStatus: string;
  statusOfWithholding?: 'FullYear' | 'PartialYear' | 'Annualized';
  position: string;
  taxObjectCode?: string;
  numberOfMonths?: number;
  salaryPensionJhtTht: DecimalInput;
  grossUpOpt?: 'Yes' | 'No';
  incomeTaxBenefit?: DecimalInput;
  otherBenefit?: DecimalInput;
  honorarium?: DecimalInput;
  insurancePaidByEmployer?: DecimalInput;
  natura?: DecimalInput;
  tantiemBonusThr?: DecimalInput;
  pensionContributionJhtThtFee?: DecimalInput;
  zakat?: DecimalInput;
  prevWhTaxSlip?: string | null;
  taxCertificate?: string;
  article21IncomeTax: DecimalInput;
  idTku: string;
  withholdingDate: string;
}

export interface Bpa1Batch {
  tin: string;
  slips: Bpa1Entry[];
}

export interface BpnrEntry {
  taxPeriodMonth: number;
  taxPeriodYear: number;
  counterpartTin: string;
  counterpartReceiptNumber?: string | null;
  counterpartName: string;
  counterpartCountry: string;
  counterpartAddress: string;
  counterpartDob?: string | null;
  counterpartBirthCity?: string | null;
  counterpartPassport?: string | null;
  counterpartKitas?: string | null;
  taxCertificate?: 'N/A' | 'COD' | 'DTP' | 'ETC';
  taxObjectCode: string;
  grossIncome: DecimalInput;
  deemed?: DecimalInput;
  rate: DecimalInput;
  document: string;
  documentNumber: string;
  documentDate: string;
  govTreasurerOpt?: 'N/A' | 'Imprest' | 'Direct';
  sp2dNumber?: string | null;
  withholdingDate: string;
  withholderIdTku: string;
}

export interface BpnrBatch {
  tin: string;
  slips: BpnrEntry[];
}

export type CoretaxDocumentType =
  | 'TaxInvoiceBulk'
  | 'InputTaxInvoiceReturn'
  | 'BpuBulk'
  | 'BpnrBulk'
  | 'MmPayrollBulk'
  | 'Bp21Bulk'
  | 'A1Bulk';
