import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSubcommandArgs, runCli } from '../src/cli.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLE_BPPU = path.join(REPO_ROOT, 'examples/bppu-pph23-jasa.xml');
const EXAMPLE_BPNR = path.join(REPO_ROOT, 'examples/bpnr-pph26-saas.xml');
const EXAMPLE_BPA1 = path.join(REPO_ROOT, 'examples/pph21-bpa1-tahunan.xml');

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'coretax-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

function captureStdout(): { restore: () => string } {
  const chunks: string[] = [];
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    return true;
  }) as typeof process.stdout.write;
  return {
    restore: () => {
      process.stdout.write = origWrite;
      return chunks.join('');
    },
  };
}

describe('CLI Argument Parsing & Execution', () => {
  it('parses flags and positionals in arbitrary order', () => {
    const parsed = parseSubcommandArgs(
      ['--type', 'BpnrBulk', '--tin=0011223344556677', 'in.xlsx', 'out.xml'],
      new Set(['--file', '-f', '-o', '--out', '--type', '--tin']),
    );
    expect(parsed.flags.get('--type')).toBe('BpnrBulk');
    expect(parsed.flags.get('--tin')).toBe('0011223344556677');
    expect(parsed.positionals).toEqual(['in.xlsx', 'out.xml']);

    expect(() => parseSubcommandArgs(['--bogus', 'file.xml'], new Set(['--file']))).toThrow(/Unknown option/);
    expect(() => parseSubcommandArgs(['--file'], new Set(['--file']))).toThrow(/Missing value/);
  });

  it('audits XML files with both positional and --file flags', async () => {
    for (const args of [
      ['audit', EXAMPLE_BPPU],
      ['audit', '--file', EXAMPLE_BPNR],
      ['audit', `--file=${EXAMPLE_BPA1}`],
    ]) {
      const cap = captureStdout();
      try {
        const code = await runCli(args);
        expect(code).toBe(0);
      } finally {
        const out = cap.restore();
        const json = JSON.parse(out) as { valid: boolean };
        expect(json.valid).toBe(true);
      }
    }
  });

  it('converts xml-to-xlsx and xlsx-to-xml with both positional output and -o flags', async () => {
    const dir = await makeTempDir();
    const posXlsx = path.join(dir, 'pos.xlsx');
    const posXml = path.join(dir, 'pos-out.xml');
    const flagXlsx = path.join(dir, 'flag.xlsx');
    const flagXml = path.join(dir, 'flag-out.xml');

    let rawOut = '';
    let cap = captureStdout();
    try {
      expect(await runCli(['xml-to-xlsx', EXAMPLE_BPPU, posXlsx])).toBe(0);
    } finally {
      rawOut = cap.restore();
    }
    const posXlsxOut = JSON.parse(rawOut) as { documentType: string; outputPath: string };
    expect(posXlsxOut.documentType).toBe('BpuBulk');
    expect(posXlsxOut.outputPath).toBe(posXlsx);

    cap = captureStdout();
    try {
      expect(await runCli(['xlsx-to-xml', posXlsx, posXml])).toBe(0);
    } finally {
      rawOut = cap.restore();
    }
    const posXmlOut = JSON.parse(rawOut) as { documentType: string; outputPath: string };
    expect(posXmlOut.documentType).toBe('BpuBulk');
    expect(posXmlOut.outputPath).toBe(posXml);
    const roundTrippedPos = await fs.readFile(posXml, 'utf8');
    expect(roundTrippedPos).toContain('<BpuBulk');

    cap = captureStdout();
    try {
      expect(await runCli(['xml-to-xlsx', EXAMPLE_BPNR, '-o', flagXlsx])).toBe(0);
    } finally {
      rawOut = cap.restore();
    }
    const flagXlsxOut = JSON.parse(rawOut) as { documentType: string };
    expect(flagXlsxOut.documentType).toBe('BpnrBulk');

    cap = captureStdout();
    try {
      expect(
        await runCli(['xlsx-to-xml', '--type', 'BpnrBulk', '--tin', '0123456789012345', flagXlsx, '-o', flagXml]),
      ).toBe(0);
    } finally {
      rawOut = cap.restore();
    }
    const flagXmlOut = JSON.parse(rawOut) as { documentType: string; outputPath: string };
    expect(flagXmlOut.documentType).toBe('BpnrBulk');
    expect(flagXmlOut.outputPath).toBe(flagXml);
    const roundTrippedFlag = await fs.readFile(flagXml, 'utf8');
    expect(roundTrippedFlag).toContain('<BpnrBulk');
  });

  it('returns exit code 2 on missing args or unknown subcommands', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      expect(await runCli(['audit'])).toBe(2);
      expect(await runCli(['audit', '--unknown'])).toBe(2);
      expect(await runCli(['xml-to-xlsx', EXAMPLE_BPPU])).toBe(2);
      expect(await runCli(['unknown-subcommand'])).toBe(2);
    } finally {
      console.error = origErr;
    }
  });
});
