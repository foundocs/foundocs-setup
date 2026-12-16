import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const [version, operation, ...args] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version) || !['context', 'tools', 'call', 'experimental', 'doctor', 'initial-import'].includes(operation)) {
  process.stderr.write('Use foundocs VERSION context|tools|call|experimental|doctor|initial-import with an installed stable version.\n');
  process.exitCode = 1;
} else {
  try {
    const { runToolCli, launcherInfo } = await import(new URL('./' + version + '.mjs', import.meta.url));
    // Older installed bundles have no capability metadata. Never forward a new verb to them.
    if (!launcherInfo && ['doctor', 'initial-import'].includes(operation)) {
      process.stderr.write('This installed version supports context|tools|call|experimental only. Run the matching npm CLI or update.\n');
      process.exitCode = 1;
    } else {
      await runToolCli(operation, args, dirname(dirname(fileURLToPath(import.meta.url))));
    }
  } catch {
    process.stderr.write('Foundocs runtime unavailable. Rerun the pinned Foundocs installation or update.\n');
    process.exitCode = 1;
  }
}
