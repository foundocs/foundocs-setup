import { readFileSync } from 'node:fs';
import metadata from '../package.json' with { type: 'json' };

export const SKILL_NAME = 'foundocs-capture-knowledge';
export const SKILL_FILES = ['SKILL.md', 'references/writing-guide.md'];

export const clientSkillRoots = { codex: '.agents', claude: '.claude', gemini: '.agents', 'grok-bot': '.foundocs', generic: '.foundocs' };
export const isClient = client => typeof client === 'string' && Object.hasOwn(clientSkillRoots, client);
export const isNeutralClient = client => client === 'grok-bot' || client === 'generic';
export const isCliOnly = client => client === 'gemini' || isNeutralClient(client);

export function skillDirectory(client) {
  if (!isClient(client)) throw new Error('Unsupported skill client');
  return `${clientSkillRoots[client]}/skills/${SKILL_NAME}`;
}

// The installed launcher has no package tree. Embed only the files used by this pin.
export function assetText(path) {
  if (typeof __FOUNDOCS_ASSETS__ !== 'undefined') {
    if (!Object.hasOwn(__FOUNDOCS_ASSETS__, path)) throw new Error('Missing packaged asset');
    return __FOUNDOCS_ASSETS__[path];
  }
  return readFileSync(new URL('../' + path, import.meta.url), 'utf8');
}

export function knowledgePolicy(client) {
  return assetText('templates/knowledge-policy.md')
    .replaceAll('{{SKILL_PATH}}', `${skillDirectory(client)}/SKILL.md`)
    .replaceAll('{{EPISODE_SKILL_PATH}}', `${skillDirectory(client).slice(0, -SKILL_NAME.length)}foundocs-capture-episode/SKILL.md`)
    .replaceAll('{{FOUNDOCS_SKILL_PATH}}', `${skillDirectory(client).slice(0, -SKILL_NAME.length)}foundocs/SKILL.md`).trim();
}

// Both layouts support mode changes. Only preview skills teach compact search.
const previewFiles = new Set([
  'foundocs-capture-episode/SKILL.md',
  'foundocs-capture-knowledge/SKILL.md',
  'foundocs-capture-knowledge/references/writing-guide.md',
  'foundocs/SKILL.md',
  'foundocs/references/configuration.md',
  'foundocs/references/document-operations.md',
  'foundocs/references/documents.md',
  'foundocs/references/lookup.md',
  'foundocs/references/project-work.md',
]);

export function experimentalSearch(binding) {
  return binding != null && Object.hasOwn(binding, 'experimental') && binding.experimental === true;
}

export function skillSources(preview) {
  return [
    { name: 'foundocs-initial-import/SKILL.md' },
    ...['SKILL.md', 'references/capture.md', 'references/story.md', 'references/recovery.md', 'scripts/record.mjs'].map(name => ({ name: `foundocs-capture-episode/${name}` })),
    ...SKILL_FILES.map(name => ({ name: `${SKILL_NAME}/${name}` })),
    ...['SKILL.md', 'references/configuration.md', 'references/lookup.md', 'references/project-work.md', 'references/document-operations.md', 'references/attachments.md', 'references/recall.md', 'references/documents.md', ...(preview ? ['references/global.md'] : []), 'references/dreaming.md', 'references/updates.md', 'scripts/check-update.mjs', 'scripts/episode-checkpoint.mjs'].map(name => ({ name: `foundocs/${name}` })),
  ].map(({ name }) => ({ name, path: `${preview && previewFiles.has(name) ? 'templates/experimental' : 'skills'}/${name}` }));
}

export function skillAssets(client, preview = false) {
  const prefix = skillDirectory(client).slice(0, -SKILL_NAME.length);
  return skillSources(preview).map(({ name, path }) => ({
    name: `${prefix}${name}`,
    content: assetText(path).replaceAll('{{CLI_VERSION}}', metadata.version),
  })).concat([{
    name: `${prefix}foundocs/release.json`,
    content: `${JSON.stringify({ version: metadata.version })}\n`,
  }]);
}
