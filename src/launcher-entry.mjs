import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const [version, operation, ...args] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version) || !['context', 'tools', 'call', 'experimental'].includes(operation)) {
  process.stderr.write('Use foundocs VERSION context|tools|call|experimental with an installed stable version.\n');
  process.exitCode = 1;
} else {
  try {
    const { runToolCli } = await import(new URL('./' + version + '.mjs', import.meta.url));
    await runToolCli(operation, args, dirname(dirname(fileURLToPath(import.meta.url))));
  } catch {
    process.stderr.write('Foundocs runtime unavailable. Rerun the pinned Foundocs installation or update.\n');
    process.exitCode = 1;
  }
}
