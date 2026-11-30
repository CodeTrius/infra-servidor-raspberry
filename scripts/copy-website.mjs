// Creates an independent copy. The original website is read only.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(workspace, '..', 'Website');
const destination = path.join(workspace, 'website-raspberry');
const manifestPath = path.join(workspace, 'copy-verification.json');
const selections = [
  'src', 'public', 'api', 'scripts', 'index.html', 'package.json',
  'package-lock.json', 'vite.config.js', 'eslint.config.js',
  '.gitignore', '.gitattributes', 'vercel.json', '.vercelignore', 'README.md', 'AGENTS.md',
];

if (!destination.startsWith(workspace + path.sep) || destination === source) {
  throw new Error('Destino fora da pasta de trabalho.');
}
// Never overwrite an existing copy, including any work already made there.
await fs.mkdir(destination);
const files = [];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function copy(relative) {
  if (path.basename(relative).startsWith('.env')) return;
  const from = path.join(source, relative);
  const to = path.join(destination, relative);
  const info = await fs.lstat(from);
  if (info.isSymbolicLink()) throw new Error(`Link simbólico não copiado: ${relative}`);
  if (info.isDirectory()) {
    await fs.mkdir(to, { recursive: true });
    for (const entry of await fs.readdir(from)) await copy(path.join(relative, entry));
    return;
  }
  if (!info.isFile()) throw new Error(`Tipo de arquivo não suportado: ${relative}`);
  const bytes = await fs.readFile(from);
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.writeFile(to, bytes, { flag: 'wx' });
  files.push({ path: relative.replaceAll(path.sep, '/'), bytes: bytes.length, sha256: hash(bytes) });
}

for (const item of selections) await copy(item);
for (const entry of files) {
  const originalHash = hash(await fs.readFile(path.join(source, entry.path)));
  const copyHash = hash(await fs.readFile(path.join(destination, entry.path)));
  if (originalHash !== entry.sha256 || copyHash !== entry.sha256) {
    throw new Error(`Arquivo mudou durante a cópia: ${entry.path}`);
  }
}
await fs.writeFile(manifestPath, JSON.stringify({
  createdAt: new Date().toISOString(), source, destination,
  verification: 'Original e cópia conferidos por SHA-256 após a cópia.',
  excluded: ['.env*', '.git', 'node_modules', 'dist', 'auditorias e arquivos avulsos fora das pastas selecionadas'],
  files,
}, null, 2) + '\n', { flag: 'wx' });
console.log(`${files.length} arquivos copiados e verificados. Originais preservados.`);
console.log(destination);
