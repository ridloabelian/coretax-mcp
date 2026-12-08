import fs from 'node:fs/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { parseAndAuditCoretaxXml } from './core/parser.js';
import { startHttpServer } from './mcp/http.js';
import { createCoretaxMcpServer, SERVER_NAME, SERVER_VERSION } from './mcp/server.js';

function printHelp(): void {
  const help = `${SERVER_NAME} v${SERVER_VERSION}
Offline deterministic MCP server for Indonesia Coretax DJP (General PKP)

Usage:
  coretax-mcp                      Run MCP server over stdio (default)
  coretax-mcp --http [options]     Run stateless Streamable HTTP MCP server
  coretax-mcp audit <file.xml>     Parse and preflight-audit a Coretax XML file
  coretax-mcp --version            Print version
  coretax-mcp --help               Print help

HTTP options:
  --port <number>   Port to bind (default: 3100)
  --host <string>   Host to bind (default: 127.0.0.1)
  CORETAX_MCP_TOKEN Optional Bearer token env var for /mcp endpoint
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

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  if (args.includes('--version') || args.includes('-v')) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }

  if (args[0] === 'audit') {
    const filePath = args[1];
    if (!filePath) {
      console.error('Usage: coretax-mcp audit <file.xml>');
      process.exit(2);
    }
    const code = await runAudit(filePath);
    process.exit(code);
  }

  if (args.includes('--http')) {
    const portIdx = args.indexOf('--port');
    const hostIdx = args.indexOf('--host');
    const port = portIdx !== -1 && args[portIdx + 1] ? Number(args[portIdx + 1]) : 3100;
    const host = hostIdx !== -1 && args[hostIdx + 1] ? args[hostIdx + 1]! : '127.0.0.1';
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      console.error(`Invalid --port value: ${args[portIdx + 1]}`);
      process.exit(2);
    }
    await startHttpServer({ host, port });
    return;
  }

  const server = createCoretaxMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[${SERVER_NAME}] v${SERVER_VERSION} running over stdio`);
}

main().catch((err) => {
  console.error(`[${SERVER_NAME}] Fatal error:`, err);
  process.exit(1);
});
