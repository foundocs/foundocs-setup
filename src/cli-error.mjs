import { SetupError } from './setup.mjs';

export function cliError(error, command) {
  if (error instanceof SetupError) return { stage: error.stage, message: error.message, ...error.details };
  // Node's parseArgs diagnostics can contain private JSON or positional values.
  // Only show a bounded option name, never the whole diagnostic or argv.
  const input = message => ({ stage: 'input', message });
  if (error?.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const option = /^Unknown option '(-{1,2}[a-zA-Z][a-zA-Z0-9-]{0,63})'/.exec(error.message)?.[1];
    if (command === 'context' && (option === '--rules' || option === '--known-rules')) {
      return input(`${option} is not valid for context. Run call --rules --root ROOT --client HOST --session-id UUID separately.`);
    }
    if (option === '--batch' && command !== 'context') {
      return input(`--batch is not valid for ${/^[a-z-]{1,32}$/.test(command ?? '') ? command : 'this command'}. Batch questions use: foundocs context --root ROOT --client HOST --brief --batch -- "Q1" "Q2".`);
    }
    return input(`Unknown option${option ? ' ' + option : ''}. See foundocs --help.`);
  }
  if (error?.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    const option = /^Option '(-{1,2}[a-zA-Z][a-zA-Z0-9-]{0,63})(?: <value>)?'/.exec(error.message)?.[1];
    return input(`Missing or invalid option value${option ? ' for ' + option : ''}. See foundocs --help.`);
  }
  if (error?.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
    return input('Unexpected positional argument. See foundocs --help.');
  }
  return { stage: 'local', message: 'Local operation failed. Check permissions and rerun; existing files and saved credentials are preserved.' };
}
