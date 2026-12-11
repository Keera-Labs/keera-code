import * as path from 'path';
import {
  AgentDirectorySource,
  resolveValidAgentDirectory,
} from './agentFolder';
import { KeeraAgent, KeeraProject, KeeraWorktree } from './types';

export const SWITCH_AGENT_WORKSPACE_COMMAND = 'keera.switchAgentWorkspace';

export const OPEN_FOLDER_SAME_WINDOW_OPTIONS = {
  forceNewWindow: false,
  forceReuseWindow: true,
} as const;

export interface SwitchAgentWorkspaceOptions {
  agent: Pick<KeeraAgent, 'id' | 'name' | 'use_worktree' | 'worktree_branch' | 'working_directory'>;
  project?: Pick<KeeraProject, 'path'> | null;
  getWorktrees: () => Promise<readonly KeeraWorktree[]>;
  getCurrentWorkspaceFolders: () => readonly string[];
  openFolderInCurrentWindow: (dirPath: string) => Promise<void> | void;
  showInfo: (message: string) => void;
  showError: (message: string) => void;
  isDirectory?: (candidatePath: string) => boolean;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

export type SwitchAgentWorkspaceResult =
  | { status: 'switched'; path: string; source: AgentDirectorySource }
  | { status: 'already_open'; path: string; source: AgentDirectorySource }
  | { status: 'failed'; error: string };

function normalizeForComparison(dirPath: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(dirPath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isAlreadyActiveSingleFolderWorkspace(
  targetPath: string,
  currentWorkspaceFolders: readonly string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (currentWorkspaceFolders.length !== 1) {
    return false;
  }
  const current = currentWorkspaceFolders[0]?.trim();
  if (!current) {
    return false;
  }
  return (
    normalizeForComparison(current, platform) ===
    normalizeForComparison(targetPath, platform)
  );
}

export async function switchCurrentWorkspaceToAgent(
  options: SwitchAgentWorkspaceOptions,
): Promise<SwitchAgentWorkspaceResult> {
  const result = await resolveValidAgentDirectory({
    agent: options.agent,
    project: options.project,
    getWorktrees: options.getWorktrees,
    isDirectory: options.isDirectory,
    homeDir: options.homeDir,
  });

  if (!result.ok) {
    options.showError(result.error);
    return { status: 'failed', error: result.error };
  }

  if (
    isAlreadyActiveSingleFolderWorkspace(
      result.path,
      options.getCurrentWorkspaceFolders(),
      options.platform,
    )
  ) {
    options.showInfo(
      `Current window is already open in "${options.agent.name}" (${result.path}).`,
    );
    return { status: 'already_open', path: result.path, source: result.source };
  }

  try {
    await options.openFolderInCurrentWindow(result.path);
    return { status: 'switched', path: result.path, source: result.source };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unexpected error';
    const message = `Failed to switch workspace to "${options.agent.name}": ${reason}`;
    options.showError(message);
    return { status: 'failed', error: message };
  }
}
