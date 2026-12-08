import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseAndAuditCoretaxXml } from './core/parser.js';
import type { CoretaxDocumentType } from './core/types.js';
import { convertCoretaxXmlToXlsxBuffer, convertDjpXlsxToCoretaxXml } from './core/xlsx-templates.js';
import { startHttpServer } from './mcp/http.js';
import { createCoretaxMcpServer, SERVER_NAME, SERVER_VERSION } from './mcp/server.js';

export interface ParsedSubcommandArgs {
  positionals: string[];
  flags: Map<string, string>;
}

/**
 * Parses subcommand CLI flags and positional tokens regardless of argument order.
 * Supports `--flag value`, `--flag=value`, and `--` end-of-options markers.
 */
export function parseSubcommandArgs(
  subArgs: readonly string[],
  valueFlags: ReadonlySet<string>,
): ParsedSubcommandArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string>();

  for (let i = 0; i < subArgs.length; i += 1) {
    const token = subArgs[i]!;
    if (token === '--') {
      positionals.push(...subArgs.slice(i + 1));
      break;
    }
    if (token.startsWith('-')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const name = token.slice(0, eqIdx);
        const value = token.slice(eqIdx + 1);
        if (!valueFlags.has(name)) {
          throw new Error(`Unknown option: ${name}`);
        }
        flags.set(name, value);
        continue;
      }
      if (valueFlags.has(token)) {
        const next = subArgs[i + 1];
        if (!next) {
          throw new Error(`Missing value for option ${token}`);
        }
        flags.set(token, next);
        i += 1;
        continue;
      }
      throw new Error(`Unknown option: ${token}`);
    }
    positionals.push(token);
  }

  return { positionals, flags };
}

function resolveInputOutputPaths(
  parsed: ParsedSubcommandArgs,
): { inPath: string | undefined; outPath: string | undefined } {
  const fileFlag = parsed.flags.get('--file') ?? parsed.flags.get('-f');
  const outFlag = parsed.flags.get('-o') ?? parsed.flags.get('--out');
  const inPath = fileFlag ?? parsed.positionals[0];
  const outPath = outFlag ?? (fileFlag ? parsed.positionals[0] : parsed.positionals[1]);
  return { inPath, outPath };
}

function printHelp(): void {
  const help = `${SERVER_NAME} v${SERVER_VERSION}
Offline deterministic MCP server for Indonesia Coretax DJP (General PKP)

Usage:
  coretax-mcp                                                Run MCP server over stdio (default)
  coretax-mcp --http [options]                               Run stateless Streamable HTTP MCP server
  coretax-mcp audit [--file] <file.xml>                      Parse and preflight-audit a Coretax XML file
  coretax-mcp xlsx-to-xml [--file] <file.xlsx> [out.xml]     Convert DJP Excel (.xlsx) to Coretax XML
  coretax-mcp xml-to-xlsx [--file] <file.xml> <out.xlsx>     Export Coretax XML to Excel (.xlsx)
  coretax-mcp --version                                      Print version
  coretax-mcp --help                                         Print help

XLSX options:
  -o, --out <path>  Output file path (also accepted positionally as 2nd path argument)
  --type <auto|TaxInvoiceBulk|InputTaxInvoiceReturn|BpuBulk|BpnrBulk|MmPayrollBulk|Bp21Bulk|A1Bulk>
  --tin <16-digits>

HTTP options:
  --port <number>          Port to bind (default: 3100)
  --host <string>          Host to bind (default: 127.0.0.1)
  CORETAX_MCP_TOKEN        Optional Bearer token env var for /mcp endpoint
  CORETAX_HTTP_ALLOW_FS=1  Allow filePath/outputPath in HTTP mode (disabled by default)
`;
  process.stdout.write(help);
}

async function runAudit(filePath: string): Promise<number> {
  const xml = await fs.readFile(filePath, 'utf8');
  const result = parseAndAuditCoretaxXml(xml);
  process.stdout.write(
    `${JSON.stringify(
      {
        documentType: result.documentType,
        valid: result.valid,
        summary: result.summary,
        errorCount: result.errors.length,
        warningCount: result.warnings.length,
        errors: result.errors,
        warnings: result.warnings,
      },
      null,
      2,
    )}\n`,
  );
  return result.valid ? 0 : 1;
}

/**
 * Executes CLI commands and returns an exit code (`0`, `1`, `2`) or `'server'` when long-running MCP transport started.
 */
export async function runCli(args: readonly string[]): Promise<number | 'server'> {
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return 0;
  }

  if (args.includes('--version') || args.includes('-v')) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return 0;
  }

  const cmd = args[0];

  if (cmd === 'audit') {
    let parsed: ParsedSubcommandArgs;
    try {
      parsed = parseSubcommandArgs(args.slice(1), new Set(['--file', '-f']));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      console.error('Usage: coretax-mcp audit [--file] <file.xml>');
      return 2;
    }
    const filePath = parsed.flags.get('--file') ?? parsed.flags.get('-f') ?? parsed.positionals[0];
    if (!filePath || parsed.positionals.length > (parsed.flags.has('--file') || parsed.flags.has('-f') ? 0 : 1)) {
      console.error('Usage: coretax-mcp audit [--file] <file.xml>');
      return 2;
    }
    return runAudit(filePath);
  }

  if (cmd === 'xlsx-to-xml') {
    let parsed: ParsedSubcommandArgs;
    try {
      parsed = parseSubcommandArgs(
        args.slice(1),
        new Set(['--file', '-f', '-o', '--out', '--type', '--tin']),
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      console.error('Usage: coretax-mcp xlsx-to-xml [--file] <input.xlsx> [output.xml | -o output.xml] [--type auto|...] [--tin 16digits]');
      return 2;
    }
    const { inPath, outPath } = resolveInputOutputPaths(parsed);
    if (!inPath) {
      console.error('Usage: coretax-mcp xlsx-to-xml [--file] <input.xlsx> [output.xml | -o output.xml] [--type auto|...] [--tin 16digits]');
      return 2;
    }
    const documentType = (parsed.flags.get('--type') ?? 'auto') as 'auto' | CoretaxDocumentType;
    const tin = parsed.flags.get('--tin');
    const buf = await fs.readFile(inPath);
    const res = await convertDjpXlsxToCoretaxXml(buf, { documentType, tin });
    if (outPath) {
      await fs.writeFile(outPath, res.xml, 'utf8');
      process.stdout.write(
        `${JSON.stringify({ documentType: res.documentType, recordCount: res.recordCount, outputPath: outPath, warnings: res.warnings }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(`${res.xml}\n`);
    }
    return 0;
  }

  if (cmd === 'xml-to-xlsx') {
    let parsed: ParsedSubcommandArgs;
    try {
      parsed = parseSubcommandArgs(args.slice(1), new Set(['--file', '-f', '-o', '--out']));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      console.error('Usage: coretax-mcp xml-to-xlsx [--file] <input.xml> (<output.xlsx> | -o <output.xlsx>)');
      return 2;
    }
    const { inPath, outPath } = resolveInputOutputPaths(parsed);
    if (!inPath || !outPath) {
      console.error('Usage: coretax-mcp xml-to-xlsx [--file] <input.xml> (<output.xlsx> | -o <output.xlsx>)');
      return 2;
    }
    const xml = await fs.readFile(inPath, 'utf8');
    const res = await convertCoretaxXmlToXlsxBuffer(xml);
    await fs.writeFile(outPath, res.buffer);
    process.stdout.write(
      `${JSON.stringify({ documentType: res.documentType, sheetNames: res.sheetNames, rowCount: res.rowCount, outputPath: outPath }, null, 2)}\n`,
    );
    return 0;
  }

  if (args.includes('--http')) {
    let parsed: ParsedSubcommandArgs;
    try {
      parsed = parseSubcommandArgs(
        args.filter((arg) => arg !== '--http'),
        new Set(['--port', '--host']),
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
    const portStr = parsed.flags.get('--port');
    const port = portStr !== undefined ? Number(portStr) : 3100;
    const host = parsed.flags.get('--host') ?? '127.0.0.1';
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`Invalid --port value: ${portStr ?? ''}`);
      return 2;
    }
    await startHttpServer({ host, port });
    return 'server';
  }

  if (args.length > 0 && !(args.length === 1 && args[0] === '--stdio')) {
    console.error(`Unknown command or arguments: ${args.join(' ')}`);
    printHelp();
    return 2;
  }

  const server = createCoretaxMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[${SERVER_NAME}] v${SERVER_VERSION} running over stdio`);
  return 'server';
}

function isDirectCliInvocation(): boolean {
  if (process.env['VITEST']) return false;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fsSync.realpathSync(entry) === fsSync.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  runCli(process.argv.slice(2))
    .then((status) => {
      if (typeof status === 'number') {
        process.exit(status);
      }
    })
    .catch((err) => {
      console.error(`[${SERVER_NAME}] Fatal error:`, err);
      process.exit(1);
    });
}
