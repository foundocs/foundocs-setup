import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import metadata from '../package.json' with { type: 'json' };
import { privateDirectory, atomicWrite, textFile, SetupError } from './setup.mjs';

const posix = `#!/bin/sh
case "$1" in ''|.*|*[!0-9.]*) echo 'Use an installed Foundocs version.' >&2; exit 1;; esac
dir="\${0%/*}/../cli"
if ! IFS= read -r node < "$dir/$1.node" || [ ! -x "$node" ]; then
  echo 'Foundocs runtime or Node missing. Rerun the pinned Foundocs installation or update with an installed Node.' >&2
  exit 1
fi
exec "$node" "$dir/entry.mjs" "$@"
`;

const powershell = `if ($args.Count -eq 0 -or $args[0] -notmatch '^\\d+\\.\\d+\\.\\d+$') {
  [Console]::Error.WriteLine('Use an installed Foundocs version.')
  exit 1
}
$dir = Join-Path $PSScriptRoot '../cli'
$pin = Join-Path $dir ($args[0] + '.node')
$node = Get-Content -LiteralPath $pin -TotalCount 1 -ErrorAction SilentlyContinue
if (!$node -or !(Test-Path -LiteralPath $node -PathType Leaf)) {
  [Console]::Error.WriteLine('Foundocs runtime or Node missing. Rerun the pinned Foundocs installation or update with an installed Node.')
  exit 1
}
& $node (Join-Path $dir 'entry.mjs') @args
exit $LASTEXITCODE
`;

// Keep the executable prefix stable across versions and resolve code only inside private storage.
export const launcherPath = storage => join(storage, 'bin', process.platform === 'win32' ? 'foundocs.ps1' : 'foundocs');

export async function installLauncher(storage) {
  const bin = join(storage, 'bin');
  const runtimes = join(storage, 'cli');
  await privateDirectory(bin);
  await privateDirectory(runtimes);
  const windows = process.platform === 'win32';
  const path = launcherPath(storage);
  const script = windows ? powershell : posix;
  const before = await textFile(path);
  if (before !== null && before !== script) {
    throw new SetupError('preflight', 'A different launcher exists. Preserve and reconcile it before retrying.', { path });
  }
  const source = new URL('../dist/project-tools.mjs', import.meta.url);
  try {
    const { launcherInfo, runToolCli } = await import(source);
    if (launcherInfo.version !== metadata.version || typeof runToolCli !== 'function' ||
        !['call', 'doctor', 'initial-import', 'episode'].every(name => launcherInfo.commands.includes(name))) throw new Error();
  } catch {
    throw new SetupError('preflight', 'The bundled CLI is missing, incompatible or incomplete. Reinstall the published package.');
  }
  const bundle = await readFile(source);
  await atomicWrite(join(runtimes, metadata.version + '.mjs'), bundle);
  await atomicWrite(join(runtimes, metadata.version + '.node'), process.execPath + '\n');
  await atomicWrite(join(runtimes, 'entry.mjs'), await readFile(new URL('./launcher-entry.mjs', import.meta.url)));
  if (before === null) await atomicWrite(path, script, windows ? 0o600 : 0o700);
  return path;
}
