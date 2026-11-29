import { build } from 'esbuild';
import { mkdir, readdir, copyFile, lstat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildAdmin } from './admin-build.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist');
const allowedOutputs = new Set(['index.html', 'admin-shell', 'styles.css', 'app.js', 'favicon.svg']);
const retiredOutputs = new Set(['admin.html', 'admin.js']);
await mkdir(output, { recursive: true });
if ((await lstat(output)).isSymbolicLink()) throw new Error('dist must not be a symlink.');
// Refuse unexpected files rather than uploading stale/private content or deleting unknown work.
for (const entry of await readdir(output, { withFileTypes: true })) {
  if (entry.name === 'admin' && entry.isDirectory()) continue;
  if (retiredOutputs.has(entry.name) && entry.isFile()) {
    await unlink(join(output, entry.name));
    continue;
  }
  if (!allowedOutputs.has(entry.name) || !entry.isFile()) throw new Error('Unexpected file in dist; inspect it before building.');
}
for (const name of ['index.html', 'styles.css', 'favicon.svg']) {
  const source = join(root, 'web', name);
  if (!(await lstat(source)).isFile()) throw new Error('Static source must be a regular file.');
  await copyFile(source, join(output, name));
}
await build({
  entryPoints: [join(root, 'web/app.ts')],
  outdir: output,
  bundle: true,
  format: 'iife',
  target: ['firefox68'],
  minify: true,
  sourcemap: false,
  legalComments: 'none',
});
await buildAdmin(output);
console.log('Built Firefox 68 display and TanStack Start admin; no cloud resources created.');
