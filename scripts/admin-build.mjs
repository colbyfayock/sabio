import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, serialize } from 'parse5';

const adminRoot = fileURLToPath(new URL('../admin/', import.meta.url));
const assetName = /^[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,64}\.js$/;

export async function buildAdmin(output) {
  execFileSync('vite', ['build'], { cwd: adminRoot, stdio: 'inherit' });
  const client = join(adminRoot, 'dist', 'client');
  const clientEntries = await readdir(client, { withFileTypes: true });
  if (clientEntries.length !== 2 ||
      !clientEntries.some((entry) => entry.name === '_shell.html' && entry.isFile()) ||
      !clientEntries.some((entry) => entry.name === 'assets' && entry.isDirectory())) {
    throw new Error('Unexpected Start client build output.');
  }
  const assets = new Map();
  for (const entry of await readdir(join(client, 'assets'), { withFileTypes: true })) {
    if (!entry.isFile() || !assetName.test(entry.name)) throw new Error('Unexpected Start client asset.');
    assets.set(entry.name, await readFile(join(client, 'assets', entry.name)));
  }

  const shell = parse(await readFile(join(client, '_shell.html'), 'utf8'));
  const assertAsset = (path) => {
    if (!path?.startsWith('/admin/assets/') || !assets.has(path.slice('/admin/assets/'.length))) {
      throw new Error('Start shell references an unexpected asset.');
    }
  };
  function prepare(node) {
    const attrs = node.attrs ?? [];
    if (attrs.some(({ name }) => name.startsWith('on') || name === 'style') || node.nodeName === 'style') {
      throw new Error('Start shell requires an unsupported inline policy.');
    }
    if (node.nodeName === 'script') {
      const source = attrs.find(({ name }) => name === 'src');
      if (source) assertAsset(source.value);
      else {
        const code = node.childNodes.map((child) => child.value).join('');
        const hash = createHash('sha256').update(code).digest('hex');
        const name = `bootstrap-${hash}.js`;
        assets.set(name, code);
        attrs.push({ name: 'src', value: `/admin/assets/${name}` });
        node.childNodes = [];
      }
    }
    if (node.nodeName === 'link') {
      const rel = attrs.find(({ name }) => name === 'rel')?.value;
      const href = attrs.find(({ name }) => name === 'href')?.value;
      if (rel === 'modulepreload') assertAsset(href);
      else if (!(rel === 'stylesheet' && href === '/styles.css') && !(rel === 'icon' && href === '/favicon.svg')) {
        throw new Error('Start shell contains an unexpected link.');
      }
    }
    for (const child of node.childNodes ?? []) prepare(child);
  }
  prepare(shell);

  const adminDir = join(output, 'admin');
  const assetDir = join(adminDir, 'assets');
  await mkdir(adminDir, { recursive: true });
  const adminEntries = await readdir(adminDir, { withFileTypes: true });
  if (adminEntries.some((entry) => entry.name !== 'assets' || !entry.isDirectory())) {
    throw new Error('Unexpected file in dist/admin.');
  }
  await mkdir(assetDir, { recursive: true });
  const oldAssets = await readdir(assetDir, { withFileTypes: true });
  if (oldAssets.some((entry) => !entry.isFile() || !assetName.test(entry.name))) {
    throw new Error('Unexpected file in dist/admin/assets.');
  }
  for (const [name, contents] of assets) await writeFile(join(assetDir, name), contents);
  await writeFile(join(output, 'admin-shell'), serialize(shell));
  for (const { name } of oldAssets) if (!assets.has(name)) await unlink(join(assetDir, name));
}
