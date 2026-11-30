import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  applyApiSecurityHeaders,
  createRateLimiter,
  getClientIp,
  readJsonBody,
} from './requestSecurity.js';
import { validateSpiceNetlist } from './spiceValidation.js';

const execFileAsync = promisify(execFile);
const maxOutputBytes = 512 * 1024;
const configuredLimit = Number.parseInt(process.env.SPICE_RATE_LIMIT_PER_MINUTE || '6', 10);
const spiceRateLimit = createRateLimiter({
  limit: Number.isFinite(configuredLimit) && configuredLimit > 0 ? configuredLimit : 6,
  windowMs: 60_000,
});

export default async function handler(request, response) {
  applyApiSecurityHeaders(response);

  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    response.status(405).json({ error: 'Use POST with { netlist }.' });
    return;
  }

  const rateLimit = spiceRateLimit(getClientIp(request));
  if (!rateLimit.allowed) {
    response.setHeader('Retry-After', String(rateLimit.retryAfterSeconds));
    response.status(429).json({ error: 'Muitas simulações em pouco tempo. Tente novamente em instantes.' });
    return;
  }

  const ngspiceCommand = process.env.NGSPICE_COMMAND || 'ngspice';
  const tempDir = await mkdtemp(join(tmpdir(), 'archilyra-spice-'));

  try {
    const { netlist } = await readJsonBody(request, { maxBytes: 16 * 1024 });
    const validation = validateSpiceNetlist(netlist);

    if (!validation.ok) {
      response.status(400).json({ error: validation.error });
      return;
    }

    const inputPath = join(tempDir, 'circuit.cir');
    const outputPath = join(tempDir, 'ngspice.log');
    await writeFile(inputPath, validation.netlist, { encoding: 'utf8', flag: 'wx' });
    await execFileAsync(ngspiceCommand, ['-b', '-o', outputPath, inputPath], {
      timeout: 5_000,
      maxBuffer: maxOutputBytes,
      windowsHide: true,
    });

    const outputStats = await stat(outputPath);
    if (outputStats.size > maxOutputBytes) {
      response.status(422).json({ error: 'A simulação produziu uma saída maior que o limite permitido.' });
      return;
    }

    const log = await readFile(outputPath, 'utf8');
    response.status(200).json({ engine: 'ngspice', log });
  } catch (error) {
    if (error?.statusCode) {
      response.status(error.statusCode).json({ error: error.publicMessage });
      return;
    }

    console.error('SPICE execution failed', error);
    response.status(500).json({ error: 'Não foi possível executar a simulação neste ambiente.' });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
