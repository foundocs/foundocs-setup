#!/usr/bin/env node
import { install, doctor, rollback, updateInstallation, migrate, upgradeRuntime, SetupError } from './setup.mjs';

const [command, ...args] = process.argv.slice(2);
try {
  if (command === '--help' || command === '-h') {
    process.stdout.write('foundocs install --root ABSOLUTE_PATH [--client CLIENT] < private-input.json\nfoundocs onboard --root ABSOLUTE_PATH --client CLIENT\nfoundocs doctor --root ABSOLUTE_PATH\nfoundocs update --root ABSOLUTE_PATH\nfoundocs update-skills --root ABSOLUTE_PATH (alias for update)\nfoundocs rollback --root ABSOLUTE_PATH\nfoundocs migrate --root ABSOLUTE_PATH\nfoundocs upgrade-runtime --root ABSOLUTE_PATH\nfoundocs mcp --project-id UUID\nfoundocs experimental on|off|status --root ABSOLUTE_PATH\nfoundocs context --root ABSOLUTE_PATH [--client CLIENT] [--standard | --compact | --brief] "QUESTION"\nfoundocs context --root ABSOLUTE_PATH [--client CLIENT] --brief --batch -- "QUESTION" ... (experimental, 1-10)\nfoundocs search-mcp --root ABSOLUTE_PATH [--client CLIENT] [--focused] (experimental, read-only)\nfoundocs tools --root ABSOLUTE_PATH [--client CLIENT] [--name TOOL]\nfoundocs call --root ABSOLUTE_PATH [--client CLIENT] --rules [--session-id UUID [--known-rules STAMP]]\nfoundocs call --root ABSOLUTE_PATH [--client CLIENT] [--compact] --name TOOL [--session-id UUID] [--json JSON | < arguments.json]\nfoundocs episode record --root ABSOLUTE_PATH --client CLIENT [--storage PRIVATE_DIR] [--json PUBLIC_JSON] (default: private stdin)\nfoundocs episode archive --root ABSOLUTE_PATH --client CLIENT [--id ID ...] [--json JSON | < arguments.json]\nfoundocs episode restore --root ABSOLUTE_PATH --client CLIENT [--id ID ...] [--json JSON | < arguments.json]\nfoundocs episode delete --root ABSOLUTE_PATH --client CLIENT [--id ID ...] [--json JSON | < arguments.json] --yes\n  Repeat --id or supply episodeIds in JSON (1-100 unique IDs). Delete requires archived episodes and --yes.\nfoundocs initial-import offer --root ABSOLUTE_PATH --client CLIENT\nfoundocs initial-import review --root ABSOLUTE_PATH --client CLIENT < draft.json\nfoundocs initial-import status|approve|retry --url REVIEW_URL\nfoundocs dream-sessions scan|batch|submit|defer|page|ack --root ABSOLUTE_PATH < request.json\nfoundocs install-global [--client CLIENT] < private-input.json\nfoundocs project create|link --client CLIENT --root ABSOLUTE_PATH [--workspace NAME_OR_ID] [--name NAME | --id UUID] [--replace OLD_UUID]\nfoundocs workspace list|default|update --client CLIENT [--workspace NAME_OR_ID]\nCLIENT: codex|claude|gemini|grok-bot|generic\nInstall reads the one-time code from private stdin only. Never put credentials in argv or shell command text.\n');
  } else if (command === 'install' || command === 'install-global') {
    const global = command === 'install-global';
    const flags = global ? args : args.slice(2);
    if ((!global && (args[0] !== '--root' || !args[1])) || (flags.length && (flags.length !== 2 || flags[0] !== '--client'))) {
      throw new SetupError('input', 'Use install --root ABSOLUTE_PATH or install-global with optional --client CLIENT.');
    }
    if (process.stdin.isTTY) throw new SetupError('input', 'Supply installation JSON through private stdin.');
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (Buffer.byteLength(input) > 16384) throw new SetupError('input', 'Installation input exceeds 16 KiB.');
    }
    try { input = JSON.parse(input); } catch { throw new SetupError('input', 'Installation input must be JSON.'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SetupError('input', 'Expected an installation object.');
    if (flags.length) {
      if (Object.hasOwn(input, 'client') && input.client !== flags[1]) throw new SetupError('input', '--client differs from the installation JSON client.');
      input.client = flags[1];
    }
    if (!input.client) throw new SetupError('input', 'Provide --client or a JSON client.');
    const result = global ? await (await import('./global.mjs')).installGlobal(input) : await install(args[1], input);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else if (['project', 'workspace', 'mcp-global'].includes(command)) {
    const { globalCommand } = await import('./global.mjs');
    const result = await globalCommand(command, args);
    if (result) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else if (['onboard', 'tools', 'call', 'context', 'experimental', 'initial-import', 'episode'].includes(command)) {
    const { runToolCli } = await import('./project-tools.mjs');
    await runToolCli(command, args);
  } else if (command === 'dream-sessions') {
    if (args.length !== 3 || !['scan', 'batch', 'submit', 'defer', 'page', 'ack'].includes(args[0]) || args[1] !== '--root') throw new SetupError('input', 'Use dream-sessions scan|batch|submit|defer|page|ack --root ABSOLUTE_PATH with the configured projectId on stdin.');
    let input = '';
    for await (const chunk of process.stdin) { input += chunk; if (Buffer.byteLength(input) > (args[0] === 'submit' ? 4 * 1024 * 1024 : 16384)) throw new SetupError('input', 'Session review input exceeds the size limit.'); }
    const { dreamSessions } = await import('./dream-sessions.mjs');
    try { process.stdout.write(JSON.stringify(await dreamSessions(args[0], args[2], JSON.parse(input))) + '\n'); }
    catch { throw new SetupError('dream-sessions', 'Session review did not complete. Check the binding, request, local access and current scan ID; unacknowledged findings remain pending.'); }
  } else if (command === 'search-mcp') {
    await (await import('./search-mcp.mjs')).runSearchServer(args);
  } else if (command === 'mcp') {
    if (args.length !== 2 || args[0] !== '--project-id') throw new SetupError('runtime', 'Use mcp --project-id UUID from the configured project directory.');
    const { startRuntime } = await import('./runtime.mjs');
    await startRuntime(args[1]);
  } else {
    if (!['doctor', 'rollback', 'update', 'update-skills', 'migrate', 'upgrade-runtime'].includes(command) || args.length !== 2 || args[0] !== '--root') throw new SetupError('input', 'Use install, doctor, rollback, migrate, upgrade-runtime, update, or update-skills with --root ABSOLUTE_PATH.');
    const result = await (command === 'doctor' ? doctor : ['update', 'update-skills'].includes(command) ? updateInstallation : command === 'migrate' ? migrate : command === 'upgrade-runtime' ? upgradeRuntime : rollback)(args[1]);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
} catch (error) {
  const safe = error instanceof SetupError ? { stage: error.stage, message: error.message, ...error.details } : { stage: 'local', message: 'Local operation failed. Check permissions and rerun; existing files and saved credentials are preserved.' };
  process.stderr.write(`${JSON.stringify({ ok: false, ...safe })}\n`);
  process.exitCode = 1;
}
