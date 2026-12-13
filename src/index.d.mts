import type { Client } from '@modelcontextprotocol/client';

export type AgentClient = 'codex' | 'claude' | 'gemini' | 'grok-bot' | 'generic';

export interface ProjectInstallInput {
  version: 1;
  client: AgentClient;
  projectId: string;
  workspaceId: string;
  attemptId: string;
  code: string;
  exchangeUrl: string;
  mcpUrl: string;
}

export interface SetupOptions {
  storageDir?: string;
}

export class SetupError extends Error {
  constructor(stage: string, message: string, details?: Record<string, unknown>);
  stage: string;
  details: Record<string, unknown>;
}

export function install(root: string, input: ProjectInstallInput, options?: SetupOptions): Promise<{
  ok: true; status: 'configured'; root: string; changedFiles: string[]; reusedCredential: boolean;
  client: { client: AgentClient; helper: string };
  cliPath?: string; cliVersion?: string; cliArgs?: string[];
  skills: { status: string; next: string; root?: string; paths?: string[] };
}>;
export function doctor(root: string, options?: SetupOptions): Promise<{
  ok: true; status: 'configured'; root: string; diagnostic: { status: string }; skills: { status: string };
}>;
export function updateInstallation(root: string, options?: SetupOptions): Promise<{
  ok: true; status: 'updated'; version: string; changedFiles: string[]; credentialRetained: true;
  runtime: { status: string; version: string; reconnectRequired: boolean };
}>;
export function rollback(root: string, options?: SetupOptions): Promise<{
  ok: boolean; status: 'nothing_to_restore' | 'rolled_back' | 'rollback_conflicts'; credentialRetained: true;
}>;

export function openProject(root: string, options?: SetupOptions & { client?: AgentClient }): Promise<{
  listTools(): ReturnType<Client['listTools']>;
  callTool(name: string, args?: Record<string, unknown>): ReturnType<Client['callTool']>;
  close(): Promise<void>;
}>;
