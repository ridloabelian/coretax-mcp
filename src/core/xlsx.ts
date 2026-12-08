import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { asArray, escapeXml, hasIllegalXmlChars, parseXmlSafe, xmlText } from './xml-utils.js';

export const MAX_ZIP_ENTRIES = 64;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_EXCEL_COL_INDEX = 16384;
export const MAX_EXCEL_ROW_INDEX = 1_048_576;

export interface ZipEntryInput {
  name: string;
  data: Buffer;
}

export interface XlsxSheetInput {
  name: string;
  rows: Array<Array<string | number | boolean | null>>;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validateZipEntryPath(name: string): void {
  if (!name || name.includes('\0')) {
    throw new Error('Nama entri ZIP kosong atau mengandung null byte.');
  }
  if (name.startsWith('/') || name.startsWith('\\') || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`Jalur entri ZIP absolut ditolak (path traversal protection): "${name}".`);
  }
  if (name.includes('\\') || name.includes('..') || name.split('/').includes('..')) {
    throw new Error(`Jalur entri ZIP mengandung traversal atau backslash yang ditolak: "${name}".`);
  }
}

export function writeZipBuffer(entries: ZipEntryInput[]): Buffer {
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`Jumlah entri ZIP (${entries.length}) melebihi batas maksimal ${MAX_ZIP_ENTRIES}.`);
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // Deterministic DOS timestamp: 2026-01-01 00:00:00
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const utf8Flag = 0x0800;

  for (const entry of entries) {
    validateZipEntryPath(entry.name);
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const crc = crc32(raw);

    const deflated = raw.length > 0 ? deflateRawSync(raw) : raw;
    const useDeflate = raw.length > 0 && deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : raw;

    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(utf8Flag, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBytes.copy(localHeader, 30);

    localParts.push(localHeader, payload);

    const centralHeader = Buffer.alloc(46 + nameBytes.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(utf8Flag, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBytes.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const cdBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

export function readZipBuffer(buffer: Buffer): Map<string, Buffer> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('Berkas ZIP/XLSX tidak valid atau terlalu pendek.');
  }

  const minEocdOffset = Math.max(0, buffer.length - 22 - 0xffff);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Header End of Central Directory (EOCD) ZIP tidak ditemukan.');
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    diskNumber === 0xffff ||
    cdStartDisk === 0xffff ||
    entriesOnDisk === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new Error('Arsip ZIP64 tidak didukung.');
  }
  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('Arsip ZIP multi-disk tidak didukung.');
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(
      `Jumlah entri ZIP (${totalEntries}) melebihi batas keamanan maksimal ${MAX_ZIP_ENTRIES} entri.`,
    );
  }

  const cdEnd = cdOffset + cdSize;
  if (cdOffset > eocdOffset || cdEnd > eocdOffset) {
    throw new Error('Central Directory ZIP korup atau di luar batas berkas.');
  }

  const result = new Map<string, Buffer>();
  let cursor = cdOffset;
  let declaredTotalUncompressed = 0;
  let actualTotalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (idx >= MAX_ZIP_ENTRIES) {
      throw new Error(`Jumlah entri ZIP melebihi batas keamanan maksimal ${MAX_ZIP_ENTRIES} entri.`);
    }
    if (cursor + 46 > cdEnd || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Central Directory Header ZIP tidak valid.');
    }

    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compSize = buffer.readUInt32LE(cursor + 20);
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);

    const entryEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (entryEnd > cdEnd) {
      throw new Error('Panjang metadata Central Directory ZIP melampaui batas.');
    }

    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor = entryEnd;

    validateZipEntryPath(name);

    if ((flags & 0x0001) !== 0) {
      throw new Error(`Entri ZIP terenkripsi tidak didukung: "${name}".`);
    }

    declaredTotalUncompressed += uncompSize;
    if (uncompSize > MAX_ZIP_UNCOMPRESSED_BYTES || declaredTotalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('Ukuran total dekompresi ZIP melebihi batas keamanan 25 MB.');
    }

    if (localOffset + 30 > cdOffset || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Local File Header ZIP tidak valid untuk "${name}".`);
    }

    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;

    if (dataEnd > cdOffset) {
      throw new Error(`Payload terkompresi ZIP melampaui batas untuk "${name}".`);
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let data: Buffer;

    if (method === 0) {
      if (compSize !== uncompSize) {
        throw new Error(`Ukuran Store ZIP tidak konsisten untuk "${name}".`);
      }
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressedSlice, { maxOutputLength: MAX_ZIP_UNCOMPRESSED_BYTES });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Gagal dekompresi entri "${name}" (batas 25 MB / korup): ${msg}`);
      }
    } else {
      throw new Error(`Metode kompresi ZIP (${method}) tidak didukung untuk "${name}".`);
    }

    actualTotalUncompressed += data.length;
    if (data.length > MAX_ZIP_UNCOMPRESSED_BYTES || actualTotalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('Total ukuran hasil dekompresi ZIP melebihi batas keamanan 25 MB.');
    }

    if (crc32(data) !== expectedCrc) {
      throw new Error(`Checksum CRC-32 ZIP tidak cocok untuk "${name}".`);
    }

    if (!name.endsWith('/')) {
      result.set(name, data);
    }
  }

  return result;
}

export function colIndexToLetters(index: number): string {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Indeks kolom tidak valid: ${index}`);
  }
  let n = index;
  let result = '';
  while (n >= 0) {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

export function colLettersToIndex(letters: string): number {
  const upper = letters.trim().toUpperCase();
  if (!/^[A-Z]+$/.test(upper)) {
    throw new Error(`Huruf kolom Excel tidak valid: "${letters}".`);
  }
  let idx = 0;
  for (let i = 0; i < upper.length; i += 1) {
    idx = idx * 26 + (upper.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function excelSerialToIsoDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1) {
    throw new Error(`Serial tanggal Excel tidak valid: ${serial}`);
  }
  const wholeDays = Math.floor(serial);
  const dt = new Date(Date.UTC(1899, 11, 30) + wholeDays * 86_400_000);
  return dt.toISOString().slice(0, 10);
}

function sanitizeSheetName(name: string, index: number, used: Set<string>): string {
  let clean = name.replace(/[:\\/?*[\]]/g, '_').trim();
  if (!clean) clean = `Sheet${index + 1}`;
  if (clean.length > 31) clean = clean.slice(0, 31);
  let candidate = clean;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tag = `_${suffix}`;
    candidate = `${clean.slice(0, 31 - tag.length)}${tag}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function buildSheetXml(rows: Array<Array<string | number | boolean | null>>): string {
  const rowLines: string[] = [];

  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const row = rows[rIdx] ?? [];
    const rowNum = rIdx + 1;
    const cellXmls: string[] = [];

    for (let cIdx = 0; cIdx < row.length; cIdx += 1) {
      const val = row[cIdx];
      if (val === null || val === undefined) continue;
      const cellRef = `${colIndexToLetters(cIdx)}${rowNum}`;

      if (typeof val === 'number') {
        if (!Number.isFinite(val)) {
          throw new Error(`Sel ${cellRef} berisi angka non-finite (NaN/Infinity).`);
        }
        cellXmls.push(`<c r="${cellRef}"><v>${String(val)}</v></c>`);
      } else if (typeof val === 'boolean') {
        cellXmls.push(`<c r="${cellRef}" t="b"><v>${val ? '1' : '0'}</v></c>`);
      } else {
        const str = String(val);
        if (hasIllegalXmlChars(str)) {
          throw new Error(`Sel ${cellRef} mengandung karakter kontrol XML yang tidak valid.`);
        }
        cellXmls.push(
          `<c r="${cellRef}" s="1" t="inlineStr"><is><t xml:space="preserve">${escapeXml(str)}</t></is></c>`,
        );
      }
    }

    if (cellXmls.length === 0) {
      rowLines.push(`<row r="${rowNum}"/>`);
    } else {
      rowLines.push(`<row r="${rowNum}">${cellXmls.join('')}</row>`);
    }
  }

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<sheetData>${rowLines.join('')}</sheetData>`,
    '</worksheet>',
  ].join('');
}

export function writeXlsxBuffer(sheets: XlsxSheetInput[]): Buffer {
  if (!Array.isArray(sheets) || sheets.length === 0) {
    throw new Error('Workbook XLSX harus memiliki minimal satu sheet.');
  }

  const usedNames = new Set<string>();
  const normalizedSheets = sheets.map((s, idx) => ({
    name: sanitizeSheetName(s.name, idx, usedNames),
    rows: s.rows,
  }));

  const contentTypesOverrides = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ...normalizedSheets.map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    ),
  ];

  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    ...contentTypesOverrides,
    '</Types>',
  ].join('');

  const rootRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('');

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<sheets>',
    ...normalizedSheets.map(
      (s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
    ),
    '</sheets>',
    '</workbook>',
  ].join('');

  const workbookRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...normalizedSheets.map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    ),
    `<Relationship Id="rId${normalizedSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    '</Relationships>',
  ].join('');

  const stylesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>',
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="2">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>',
  ].join('');

  const entries: ZipEntryInput[] = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    ...normalizedSheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.from(buildSheetXml(s.rows), 'utf8'),
    })),
  ];

  return writeZipBuffer(entries);
}

function getProp(obj: unknown, localName: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const rec = obj as Record<string, unknown>;
  if (localName in rec) return rec[localName];
  const suffix = `:${localName}`;
  for (const key of Object.keys(rec)) {
    if (!key.startsWith('@_') && key.endsWith(suffix)) {
      return rec[key];
    }
  }
  return undefined;
}

function getAttr(obj: unknown, attrLocalName: string): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const rec = obj as Record<string, unknown>;
  const direct = `@_${attrLocalName}`;
  if (direct in rec && rec[direct] !== undefined) {
    return String(rec[direct]);
  }
  const suffix = `:${attrLocalName}`;
  for (const key of Object.keys(rec)) {
    if (key.startsWith('@_') && key.endsWith(suffix) && rec[key] !== undefined) {
      return String(rec[key]);
    }
  }
  return undefined;
}

function getZipEntry(entries: Map<string, Buffer>, targetPath: string): Buffer | undefined {
  const direct = entries.get(targetPath);
  if (direct) return direct;
  const lower = targetPath.toLowerCase();
  for (const [k, v] of entries.entries()) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function resolveOpcTarget(baseDir: string, rawTarget: string): string {
  const trimmed = rawTarget.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('..') || trimmed.split('/').includes('..')) {
    throw new Error(`Target relasi OpenXML tidak valid: "${rawTarget}".`);
  }
  if (trimmed.startsWith('/')) {
    return trimmed.slice(1);
  }
  const clean = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  return baseDir ? `${baseDir}/${clean}` : clean;
}

function extractInlineOrSharedText(node: unknown): string {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
    return String(node);
  }
  const directT = getProp(node, 't');
  if (directT !== undefined) {
    return xmlText(directT);
  }
  const runs = asArray(getProp(node, 'r') as unknown);
  if (runs.length > 0) {
    return runs.map((run) => xmlText(getProp(run, 't'))).join('');
  }
  return xmlText(node);
}

function parseSharedStrings(buf: Buffer | undefined): string[] {
  if (!buf) return [];
  const parsed = parseXmlSafe(buf.toString('utf8'));
  const sst = getProp(parsed, 'sst');
  if (!sst || typeof sst !== 'object') return [];
  const rawItems = asArray(getProp(sst, 'si') as unknown);
  return rawItems.map((si) => extractInlineOrSharedText(si));
}

function isDateFormatCode(formatCode: string): boolean {
  const stripped = formatCode
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '');
  return /yy/i.test(stripped) && /[md]/i.test(stripped);
}

function isBuiltInDateNumFmtId(id: number): boolean {
  return (id >= 14 && id <= 22) || (id >= 45 && id <= 47);
}

function parseDateStyleIndices(buf: Buffer | undefined): Set<number> {
  const dateStyles = new Set<number>();
  if (!buf) return dateStyles;

  const parsed = parseXmlSafe(buf.toString('utf8'));
  const styleSheet = getProp(parsed, 'styleSheet');
  if (!styleSheet || typeof styleSheet !== 'object') return dateStyles;

  const customFormats = new Map<number, string>();
  const numFmts = getProp(styleSheet, 'numFmts');
  if (numFmts && typeof numFmts === 'object') {
    for (const nf of asArray(getProp(numFmts, 'numFmt') as unknown)) {
      const idStr = getAttr(nf, 'numFmtId');
      const code = getAttr(nf, 'formatCode');
      if (idStr !== undefined && code !== undefined) {
        const id = Number(idStr);
        if (Number.isInteger(id)) {
          customFormats.set(id, code);
        }
      }
    }
  }

  const cellXfs = getProp(styleSheet, 'cellXfs');
  if (cellXfs && typeof cellXfs === 'object') {
    const xfs = asArray(getProp(cellXfs, 'xf') as unknown);
    xfs.forEach((xf, idx) => {
      const idStr = getAttr(xf, 'numFmtId');
      const id = idStr !== undefined ? Number(idStr) : 0;
      if (isBuiltInDateNumFmtId(id)) {
        dateStyles.add(idx);
      } else {
        const customCode = customFormats.get(id);
        if (customCode && isDateFormatCode(customCode)) {
          dateStyles.add(idx);
        }
      }
    });
  }

  return dateStyles;
}

function parseWorksheetRows(
  buf: Buffer,
  sharedStrings: string[],
  dateStyleIndices: Set<number>,
): string[][] {
  const parsed = parseXmlSafe(buf.toString('utf8'));
  const worksheet = getProp(parsed, 'worksheet');
  if (!worksheet || typeof worksheet !== 'object') {
    throw new Error('Struktur <worksheet> XLSX tidak valid.');
  }

  const sheetData = getProp(worksheet, 'sheetData');
  if (!sheetData || typeof sheetData !== 'object') {
    return [];
  }

  const rawRows = asArray(getProp(sheetData, 'row') as unknown);
  const sparseRows = new Map<number, string[]>();
  let nextRowIdx = 0;
  let maxNonEmptyRowIdx = -1;

  for (const rowObj of rawRows) {
    if (!rowObj || typeof rowObj !== 'object') continue;
    const rAttr = getAttr(rowObj, 'r');
    let rowIdx = nextRowIdx;
    if (rAttr !== undefined && /^\d+$/.test(rAttr.trim())) {
      const parsedRowNum = Number(rAttr.trim());
      if (!Number.isSafeInteger(parsedRowNum) || parsedRowNum > MAX_EXCEL_ROW_INDEX) {
        throw new Error(`Referensi baris "${rAttr}" melebihi batas Excel (${MAX_EXCEL_ROW_INDEX}).`);
      }
      if (parsedRowNum >= 1) {
        rowIdx = parsedRowNum - 1;
      }
    }
    if (rowIdx >= MAX_EXCEL_ROW_INDEX) {
      throw new Error(`Jumlah baris worksheet melebihi batas Excel (${MAX_EXCEL_ROW_INDEX}).`);
    }
    nextRowIdx = rowIdx + 1;

    const rawCells = asArray(getProp(rowObj, 'c') as unknown);
    const rowArr: string[] = [];
    let nextColIdx = 0;

    for (const cellObj of rawCells) {
      if (!cellObj || typeof cellObj !== 'object') continue;
      const cellRef = getAttr(cellObj, 'r');
      let colIdx = nextColIdx;
      if (cellRef) {
        const match = /^([A-Za-z]+)(\d+)$/.exec(cellRef.trim());
        if (match) {
          colIdx = colLettersToIndex(match[1]!);
          const cellRowNum = Number(match[2]!);
          if (!Number.isSafeInteger(cellRowNum) || cellRowNum > MAX_EXCEL_ROW_INDEX) {
            throw new Error(`Referensi baris sel "${cellRef}" melebihi batas Excel (${MAX_EXCEL_ROW_INDEX}).`);
          }
        }
      }
      if (colIdx > MAX_EXCEL_COL_INDEX) {
        throw new Error(`Referensi kolom sel "${cellRef}" melebihi batas Excel (${MAX_EXCEL_COL_INDEX}).`);
      }
      nextColIdx = colIdx + 1;

      while (rowArr.length < colIdx) {
        rowArr.push('');
      }

      const cellType = getAttr(cellObj, 't') ?? '';
      let value = '';

      if (cellType === 's') {
        const idxStr = xmlText(getProp(cellObj, 'v')).trim();
        if (idxStr !== '') {
          const ssIdx = Number(idxStr);
          value = Number.isInteger(ssIdx) && ssIdx >= 0 ? (sharedStrings[ssIdx] ?? '') : '';
        }
      } else if (cellType === 'inlineStr') {
        const isNode = getProp(cellObj, 'is');
        value = extractInlineOrSharedText(isNode);
      } else if (cellType === 'b') {
        const rawBool = xmlText(getProp(cellObj, 'v')).trim().toLowerCase();
        if (rawBool !== '') {
          value = rawBool === '1' || rawBool === 'true' ? 'TRUE' : 'FALSE';
        }
      } else if (cellType === 'str' || cellType === 'e') {
        value = xmlText(getProp(cellObj, 'v'));
      } else {
        const rawNumStr = xmlText(getProp(cellObj, 'v')).trim();
        if (rawNumStr !== '') {
          const styleAttr = getAttr(cellObj, 's');
          const styleIdx = styleAttr !== undefined ? Number(styleAttr) : -1;
          if (dateStyleIndices.has(styleIdx)) {
            const serial = Number(rawNumStr);
            if (Number.isFinite(serial) && serial >= 1) {
              value = excelSerialToIsoDate(serial);
            } else {
              value = rawNumStr;
            }
          } else {
            value = rawNumStr;
          }
        }
      }

      rowArr[colIdx] = value;
    }

    if (rowArr.some((cell) => cell !== '')) {
      sparseRows.set(rowIdx, rowArr);
      if (rowIdx > maxNonEmptyRowIdx) {
        maxNonEmptyRowIdx = rowIdx;
      }
    }
  }

  if (maxNonEmptyRowIdx < 0) return [];

  const rows: string[][] = [];
  for (let i = 0; i <= maxNonEmptyRowIdx; i += 1) {
    rows.push(sparseRows.get(i) ?? []);
  }
  return rows;
}

export function readXlsxBuffer(buffer: Buffer): Record<string, string[][]> {
  const entries = readZipBuffer(buffer);

  // Locate workbook.xml via _rels/.rels if present, else default xl/workbook.xml
  let workbookPath = 'xl/workbook.xml';
  const rootRelsBuf = getZipEntry(entries, '_rels/.rels');
  if (rootRelsBuf) {
    const rootRelsParsed = parseXmlSafe(rootRelsBuf.toString('utf8'));
    const relsNode = getProp(rootRelsParsed, 'Relationships');
    for (const rel of asArray(getProp(relsNode, 'Relationship') as unknown)) {
      const type = getAttr(rel, 'Type') ?? '';
      const target = getAttr(rel, 'Target') ?? '';
      if (type.endsWith('/officeDocument') && target) {
        workbookPath = resolveOpcTarget('', target);
        break;
      }
    }
  }

  const workbookBuf = getZipEntry(entries, workbookPath);
  if (!workbookBuf) {
    throw new Error(`Berkas "${workbookPath}" tidak ditemukan di dalam arsip XLSX.`);
  }

  const workbookDir = workbookPath.includes('/')
    ? workbookPath.slice(0, workbookPath.lastIndexOf('/'))
    : '';
  const workbookFile = workbookPath.includes('/')
    ? workbookPath.slice(workbookPath.lastIndexOf('/') + 1)
    : workbookPath;
  const workbookRelsPath = workbookDir
    ? `${workbookDir}/_rels/${workbookFile}.rels`
    : `_rels/${workbookFile}.rels`;

  const relTargetsById = new Map<string, string>();
  let sharedStringsPath = workbookDir ? `${workbookDir}/sharedStrings.xml` : 'sharedStrings.xml';
  let stylesPath = workbookDir ? `${workbookDir}/styles.xml` : 'styles.xml';

  const wbRelsBuf = getZipEntry(entries, workbookRelsPath);
  if (wbRelsBuf) {
    const wbRelsParsed = parseXmlSafe(wbRelsBuf.toString('utf8'));
    const relsNode = getProp(wbRelsParsed, 'Relationships');
    for (const rel of asArray(getProp(relsNode, 'Relationship') as unknown)) {
      const id = getAttr(rel, 'Id');
      const target = getAttr(rel, 'Target');
      const type = getAttr(rel, 'Type') ?? '';
      if (!target) continue;
      const resolved = resolveOpcTarget(workbookDir, target);
      if (id) {
        relTargetsById.set(id, resolved);
      }
      if (type.endsWith('/sharedStrings')) {
        sharedStringsPath = resolved;
      } else if (type.endsWith('/styles')) {
        stylesPath = resolved;
      }
    }
  }

  const sharedStrings = parseSharedStrings(getZipEntry(entries, sharedStringsPath));
  const dateStyleIndices = parseDateStyleIndices(getZipEntry(entries, stylesPath));

  const workbookParsed = parseXmlSafe(workbookBuf.toString('utf8'));
  const wbNode = getProp(workbookParsed, 'workbook');
  const sheetsNode = getProp(wbNode, 'sheets');
  const sheetEntries = asArray(getProp(sheetsNode, 'sheet') as unknown);
  if (sheetEntries.length === 0) {
    throw new Error('Tidak ada sheet yang ditemukan di xl/workbook.xml.');
  }

  const result: Record<string, string[][]> = {};
  sheetEntries.forEach((sheet, idx) => {
    const sheetName = getAttr(sheet, 'name') ?? `Sheet${idx + 1}`;
    const rId = getAttr(sheet, 'id');
    const candidates: string[] = [];
    if (rId && relTargetsById.has(rId)) {
      const target = relTargetsById.get(rId)!;
      candidates.push(target);
      if (workbookDir && target.startsWith(`${workbookDir}/${workbookDir}/`)) {
        candidates.push(target.slice(workbookDir.length + 1));
      }
    }
    candidates.push(
      workbookDir ? `${workbookDir}/worksheets/sheet${idx + 1}.xml` : `worksheets/sheet${idx + 1}.xml`,
    );

    let sheetBuf: Buffer | undefined;
    for (const cand of candidates) {
      sheetBuf = getZipEntry(entries, cand);
      if (sheetBuf) break;
    }
    if (!sheetBuf) {
      throw new Error(`Worksheet XML tidak ditemukan untuk sheet "${sheetName}".`);
    }

    result[sheetName] = parseWorksheetRows(sheetBuf, sharedStrings, dateStyleIndices);
  });

  return result;
}
