import { TRANSACTION_CODES } from '../data/djp-reference.js';

export const ZERO_NPWP_16 = '0000000000000000';
export const NON_TIN_BUYER_IDTKU = '000000';

export function isExactDigits(value: string | undefined | null, length: number): boolean {
  if (typeof value !== 'string' || value.length !== length) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

export interface Npwp16ValidationResult {
  valid: boolean;
  normalized: string;
  isZeroPlaceholder: boolean;
  reason?: string;
}

export function validateNpwp16(raw: string): Npwp16ValidationResult {
  const trimmed = raw.trim();
  if (!isExactDigits(trimmed, 16)) {
    return {
      valid: false,
      normalized: trimmed,
      isZeroPlaceholder: false,
      reason: 'NPWP/NIK Coretax harus tepat 16 digit angka tanpa tanda baca.',
    };
  }
  return {
    valid: true,
    normalized: trimmed,
    isZeroPlaceholder: trimmed === ZERO_NPWP_16,
  };
}

export type TaxpayerKind = 'entity' | 'resident_individual' | 'non_resident' | 'government';

export interface Npwp15ConversionResult {
  success: boolean;
  inputDigits: string;
  npwp16?: string;
  defaultNitku22?: string;
  note: string;
}

/**
 * Convert legacy 15-digit NPWP into Coretax 16-digit identifier.
 * Strictly blocks mechanical zero-prefixing for resident individuals (per DJP NIK-as-NPWP rule).
 */
export function convertNpwp15To16(raw: string, taxpayerKind: TaxpayerKind): Npwp15ConversionResult {
  const digits = raw.replace(/[\s.-]/g, '');
  if (!isExactDigits(digits, 15)) {
    return {
      success: false,
      inputDigits: digits,
      note: 'Input NPWP lama harus terdiri dari tepat 15 digit angka (setelah menghapus titik/strip).',
    };
  }
  if (taxpayerKind === 'resident_individual') {
    return {
      success: false,
      inputDigits: digits,
      note: 'Wajib Pajak Orang Pribadi Dalam Negeri menggunakan NIK 16 digit yang sudah dipadankan di Coretax DJP, bukan menambah angka 0 di depan NPWP 15 digit.',
    };
  }
  const npwp16 = `0${digits}`;
  return {
    success: true,
    inputDigits: digits,
    npwp16,
    defaultNitku22: `${npwp16}000000`,
    note: 'NPWP Badan / Instansi Pemerintah / SPLN 15 digit dikonversi menjadi 16 digit dengan prefiks "0" + 6 digit kode cabang TKU (000000 untuk pusat).',
  };
}

export interface NitkuValidationResult {
  valid: boolean;
  normalized: string;
  tinPrefix: string;
  tkuSuffix: string;
  reason?: string;
}

export function validateNitku22(raw: string, expectedTin16?: string): NitkuValidationResult {
  const trimmed = raw.trim();
  if (!isExactDigits(trimmed, 22)) {
    return {
      valid: false,
      normalized: trimmed,
      tinPrefix: '',
      tkuSuffix: '',
      reason: 'ID TKU / NITKU harus tepat 22 digit angka (16 digit NPWP + 6 digit kode TKU).',
    };
  }
  const tinPrefix = trimmed.slice(0, 16);
  const tkuSuffix = trimmed.slice(16);
  if (expectedTin16 && tinPrefix !== expectedTin16) {
    return {
      valid: false,
      normalized: trimmed,
      tinPrefix,
      tkuSuffix,
      reason: `16 digit awal ID TKU (${tinPrefix}) tidak sama dengan NPWP/TIN (${expectedTin16}).`,
    };
  }
  return {
    valid: true,
    normalized: trimmed,
    tinPrefix,
    tkuSuffix,
  };
}

export interface FakturNumberValidationResult {
  valid: boolean;
  normalized: string;
  trxCode?: string;
  statusCode?: string;
  serial13?: string;
  reason?: string;
}

/**
 * Validate 17-digit PER-11/PJ/2025 Coretax tax invoice serial number (2-digit TrxCode + 2-digit status + 13-digit serial).
 */
export function validateFakturNumber17(raw: string): FakturNumberValidationResult {
  const trimmed = raw.trim();
  if (!isExactDigits(trimmed, 17)) {
    return {
      valid: false,
      normalized: trimmed,
      reason: 'Nomor Faktur Pajak Coretax (PER-11/PJ/2025 Pasal 37) harus tepat 17 digit angka tanpa titik/strip.',
    };
  }
  const trxCode = trimmed.slice(0, 2);
  const statusCode = trimmed.slice(2, 4);
  const serial13 = trimmed.slice(4);
  if (!TRANSACTION_CODES.has(trxCode)) {
    return {
      valid: false,
      normalized: trimmed,
      trxCode,
      statusCode,
      serial13,
      reason: `2 digit kode transaksi (${trxCode}) harus berada di antara 01 dan 10.`,
    };
  }
  return {
    valid: true,
    normalized: trimmed,
    trxCode,
    statusCode,
    serial13,
  };
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() + 1 === month &&
    dt.getUTCDate() === day
  );
}

export function isValidIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return false;
  return isRealCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function isValidDmySlashDate(value: string): boolean {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return false;
  return isRealCalendarDate(Number(m[3]), Number(m[2]), Number(m[1]));
}

export function isValidDmyDashDate(value: string): boolean {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value.trim());
  if (!m) return false;
  return isRealCalendarDate(Number(m[3]), Number(m[2]), Number(m[1]));
}

export function toIsoDateFromDmySlash(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (!isRealCalendarDate(year, month, day)) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function normalizeReturnDateToDmyDash(value: string): string | null {
  const trimmed = value.trim();
  if (isValidDmyDashDate(trimmed)) return trimmed;
  if (isValidIsoDate(trimmed)) {
    const [y, m, d] = trimmed.split('-');
    return `${d}-${m}-${y}`;
  }
  return null;
}

export function parseDmyDashToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!isValidDmyDashDate(trimmed)) return null;
  const [d, m, y] = trimmed.split('-');
  return `${y}-${m}-${d}`;
}

export function isValidMonthYear(value: string): boolean {
  const m = /^(\d{2})(\d{4})$/.exec(value.trim());
  if (!m) return false;
  const month = Number(m[1]);
  const year = Number(m[2]);
  return month >= 1 && month <= 12 && year >= 1900 && year <= 2100;
}
