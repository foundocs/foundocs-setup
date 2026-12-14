// This dependency-free file is copied out of npm's cache into private storage.
import { readFile, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { legacyCredential } from './legacy-compat.mjs';

export async function windowsPrivateAcl(path, { directory = false, apply = false, execute = promisify(execFile) } = {}) {
  const target = Buffer.from(path, 'utf16le').toString('base64');
  // Windows PowerShell 5.1 Set-Acl can try to persist audit information and
  // require SeSecurityPrivilege. Read only owner + DACL, and persist only DACL
  // changes on objects owned by this user. Never request or write the SACL.
  const type = directory ? 'Directory' : 'File';
  const script = `
$ErrorActionPreference = 'Stop'
$p = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${target}'))
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$sections = [Security.AccessControl.AccessControlSections]'Owner, Access'
$inherit = [Security.AccessControl.InheritanceFlags]'${directory ? 'ContainerInherit,ObjectInherit' : 'None'}'
function Test-PrivateAccess {
  $acl = [IO.${type}]::GetAccessControl($p, $sections)
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {
    throw 'Unexpected owner'
  }
  if (!$acl.AreAccessRulesProtected) { return $false }
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($rules.Count -eq 0) { return $false }
  foreach ($rule in $rules) {
    if ($rule.IdentityReference.Value -ne $sid.Value -or $rule.IsInherited -or
        $rule.AccessControlType -ne 'Allow' -or $rule.PropagationFlags -ne 'None' -or
        $rule.InheritanceFlags -ne $inherit -or
        ($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl) {
      return $false
    }
  }
  return $true
}
${apply ? `if (!(Test-PrivateAccess)) {
  $private = [Security.AccessControl.${type}Security]::new()
  $private.SetAccessRuleProtection($true, $false)
  $private.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
  [IO.${type}]::SetAccessControl($p, $private)
  if (!(Test-PrivateAccess)) { throw 'Private access could not be verified' }
}` : `if (!(Test-PrivateAccess)) { throw 'Unsafe access rules' }`}
`;
  await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 10000, windowsHide: true, maxBuffer: 65536 });
}

export async function readCredential(path, projectId, workspaceId) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('Credential permissions are unsafe.');
  if (process.platform === 'win32') await windowsPrivateAcl(path);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  if (saved.projectId !== projectId || saved.workspaceId !== workspaceId || typeof saved.value !== 'string' || !saved.value || /[\r\n]/.test(saved.value)) throw new Error('Credential identity is invalid.');
  // Environment compatibility is explicit and scoped. A shell's unrelated key
  // must never silently override this installation's saved workspace key.
  const envMatches = process.env.FOUNDOCS_PROJECT_ID === projectId && process.env.FOUNDOCS_WORKSPACE_ID === workspaceId;
  const hasCurrentScope = ['FOUNDOCS_API_KEY', 'FOUNDOCS_PROJECT_ID', 'FOUNDOCS_WORKSPACE_ID'].some(name => process.env[name] !== undefined);
  const override = hasCurrentScope ? (envMatches ? process.env.FOUNDOCS_API_KEY : undefined) : legacyCredential(process.env, projectId, workspaceId);
  const value = override || saved.value;
  if (/[\r\n]/.test(value)) throw new Error('Credential is invalid.');
  return value;
}

if (process.argv[1] && process.argv[2] === '--headers' && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [path, projectId, workspaceId] = process.argv.slice(3);
    const key = await readCredential(path, projectId, workspaceId);
    process.stdout.write(JSON.stringify({ Authorization: `Bearer ${key}` }));
  } catch {
    process.stderr.write('Foundocs authentication unavailable. Run foundocs doctor.\n');
    process.exitCode = 1;
  }
}
