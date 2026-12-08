import { XMLParser } from 'fast-xml-parser';

// eslint-disable-next-line no-control-regex
const ILLEGAL_XML_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const DECIMAL_RE = /^(\d+)(?:\.(\d{1,2}))?$/;
const DOCTYPE_OR_ENTITY_RE = /<!(?:DOCTYPE|ENTITY)\b/i;

export function hasIllegalXmlChars(value: string): boolean {
  return ILLEGAL_XML_CHAR_RE.test(value);
}

export function assertNoIllegalXmlChars(value: string, fieldPath: string): string {
  if (hasIllegalXmlChars(value)) {
    throw new Error(`${fieldPath}: contains illegal XML control character.`);
  }
  return value;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface ParsedDecimal {
  ok: true;
  cents: bigint;
  normalized: string;
}

export interface ParsedDecimalError {
  ok: false;
  code: string;
  message: string;
}

export function tryParseDecimalToCents(
  value: number | string | undefined | null,
): ParsedDecimal | ParsedDecimalError {
  if (value === undefined || value === null || value === '') {
    return { ok: false, code: 'DECIMAL_REQUIRED', message: 'Nilai angka wajib diisi.' };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return { ok: false, code: 'DECIMAL_NOT_FINITE', message: 'Nilai angka harus finite (bukan NaN/Infinity).' };
    }
    if (value < 0) {
      return { ok: false, code: 'DECIMAL_NEGATIVE', message: 'Nilai angka tidak boleh negatif.' };
    }
    const str = String(value);
    if (/[eE]/.test(str)) {
      return {
        ok: false,
        code: 'DECIMAL_SCIENTIFIC_OR_NOISE',
        message: 'Gunakan string angka desimal eksplisit untuk nominal sangat besar atau sangat kecil.',
      };
    }
    return tryParseDecimalToCents(str);
  }
  if (typeof value !== 'string') {
    return { ok: false, code: 'DECIMAL_TYPE', message: 'Nilai angka harus bertipe number atau string.' };
  }
  const trimmed = value.trim();
  if (trimmed.startsWith('-')) {
    return { ok: false, code: 'DECIMAL_NEGATIVE', message: 'Nilai angka tidak boleh negatif.' };
  }
  const match = DECIMAL_RE.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      code: 'DECIMAL_FORMAT',
      message: `Angka '${trimmed}' tidak valid (maksimal 2 digit desimal dengan titik, tanpa noise float).`,
    };
  }
  const whole = match[1] ?? '0';
  const frac = (match[2] ?? '').padEnd(2, '0');
  const cents = BigInt(whole) * 100n + BigInt(frac);
  return {
    ok: true,
    cents,
    normalized: centsToXmlString(cents),
  };
}

export function parseDecimalToCents(value: number | string, fieldPath: string): bigint {
  const res = tryParseDecimalToCents(value);
  if (!res.ok) {
    throw new Error(`${fieldPath}: ${res.message}`);
  }
  return res.cents;
}

export function centsToXmlString(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  const whole = abs / 100n;
  const rem = abs % 100n;
  if (rem === 0n) {
    return `${sign}${whole.toString()}`;
  }
  const frac = rem.toString().padStart(2, '0').replace(/0+$/, '');
  return `${sign}${whole.toString()}.${frac}`;
}

export function centsToRupiahNumber(cents: bigint): number {
  return Number(cents) / 100;
}

/**
 * Multiply cents by (num / den) with half-up rounding to the nearest cent (0.01 IDR).
 */
export function roundRatioCents(cents: bigint, num: bigint, den: bigint): bigint {
  if (den <= 0n) {
    throw new Error('Denominator must be positive.');
  }
  if (cents < 0n || num < 0n) {
    throw new Error('Ratio inputs must be non-negative.');
  }
  return (cents * num + den / 2n) / den;
}

/**
 * Multiply cents by (num / den) with half-up rounding to whole IDR (multiple of 100 cents).
 */
export function roundRatioToWholeRupiahCents(cents: bigint, num: bigint, den: bigint): bigint {
  if (den <= 0n) {
    throw new Error('Denominator must be positive.');
  }
  const scaledDen = den * 100n;
  const rupiah = (cents * num + scaledDen / 2n) / scaledDen;
  return rupiah * 100n;
}

export function absBigInt(val: bigint): bigint {
  return val < 0n ? -val : val;
}

export function xmlTag(
  name: string,
  value: string | null | undefined,
  indent: string,
  options?: { nillable?: boolean },
): string {
  if (value === null && options?.nillable) {
    return `${indent}<${name} xsi:nil="true"/>`;
  }
  if (value === undefined || value === null || value === '') {
    return `${indent}<${name}/>`;
  }
  return `${indent}<${name}>${escapeXml(value)}</${name}>`;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  removeNSPrefix: false,
});

export function parseXmlSafe(xml: string): Record<string, unknown> {
  if (typeof xml !== 'string' || xml.trim().length === 0) {
    throw new Error('XML input is empty.');
  }
  if (Buffer.byteLength(xml, 'utf8') > 20 * 1024 * 1024) {
    throw new Error('XML payload exceeds 20 MB safety limit.');
  }
  if (DOCTYPE_OR_ENTITY_RE.test(xml)) {
    throw new Error('XML containing DOCTYPE or ENTITY declarations is rejected for XXE protection.');
  }
  const parsed = xmlParser.parse(xml) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Unable to parse XML document.');
  }
  return parsed;
}

export function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null || val === '') return [];
  return Array.isArray(val) ? val : [val];
}

export function xmlText(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (obj['@_xsi:nil'] === 'true' || obj['@_nil'] === 'true') {
      return '';
    }
    if ('#text' in obj) {
      return String(obj['#text'] ?? '');
    }
    return '';
  }
  return String(val);
}

export function xmlNullableText(val: unknown): string | null {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (obj['@_xsi:nil'] === 'true' || obj['@_nil'] === 'true') {
      return null;
    }
    if ('#text' in obj) {
      const txt = String(obj['#text'] ?? '');
      return txt === '' ? null : txt;
    }
    return null;
  }
  const str = String(val);
  return str === '' ? null : str;
}
