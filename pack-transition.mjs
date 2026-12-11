// Build the final scoped release from the verified public package payload.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [tarball, destination] = process.argv.slice(2);
if (!tarball || !destination) throw new Error('Usage: node pack-transition.mjs CANONICAL_TARBALL OUTPUT_DIRECTORY');
const staging = mkdtempSync(join(tmpdir(), 'foundocs-transition-'));
try {
  execFileSync('tar', ['-xzf', resolve(tarball), '-C', staging]);
  const cwd = join(staging, 'package');
  const manifestPath = join(cwd, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, 'foundocs');
  assert.equal(pkg.version, '0.7.0', 'Only the final transition release can use the scoped name');
  pkg.name = '@foundocs/foundocs-setup';
  pkg.bin = { 'foundocs-setup': pkg.bin.foundocs };
  pkg.description = 'Final compatibility release. Use foundocs for new installations and updates.';
  delete pkg.scripts;
  writeFileSync(manifestPath, JSON.stringify(pkg, null, 2) + '\n');
  execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', resolve(destination)], { cwd, stdio: 'inherit' });
} finally {
  rmSync(staging, { recursive: true, force: true });
}
