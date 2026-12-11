import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { KeeraAgent, KeeraProject, KeeraWorktree } from './types';

export const DEFAULT_DOUBLE_CLICK_WINDOW_MS = 400;

export type AgentDirectorySource = 'worktree' | 'working_directory' | 'project';

export interface AgentDirectoryResolution {
  path: string;
  source: AgentDirectorySource;
}

export interface ResolveAgentDirectoryInput {
  agent: Pick<KeeraAgent, 'id' | 'use_worktree' | 'worktree_branch' | 'working_directory'>;
  project?: Pick<KeeraProject, 'path'> | null;
  worktrees?: readonly KeeraWorktree[];
  isDirectory?: (candidatePath: string) => boolean;
  homeDir?: string;
}

export interface ResolveValidAgentDirectoryOptions {
  agent: Pick<KeeraAgent, 'id' | 'name' | 'use_worktree' | 'worktree_branch' | 'working_directory'>;
  project?: Pick<KeeraProject, 'path'> | null;
  getWorktrees: () => Promise<readonly KeeraWorktree[]> | readonly KeeraWorktree[];
  isDirectory?: (candidatePath: string) => boolean;
  homeDir?: string;
}

export type ValidAgentDirectoryResult =
  | { ok: true; path: string; source: AgentDirectorySource }
  | { ok: false; error: string };

export interface OpenAgentDirectoryOptions {
  agent: Pick<KeeraAgent, 'id' | 'name' | 'use_worktree' | 'worktree_branch' | 'working_directory'>;
  project?: Pick<KeeraProject, 'path'> | null;
  getWorktrees: () => Promise<readonly KeeraWorktree[]>;
  openFolder: (dirPath: string) => Promise<void> | void;
  showError: (message: string) => void;
  isDirectory?: (candidatePath: string) => boolean;
  homeDir?: string;
}

export function expandAndResolvePath(rawPath: string, homeDir: string = os.homedir()): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed === '~') {
    return path.resolve(homeDir);
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(path.join(homeDir, trimmed.slice(2)));
  }
  return path.resolve(trimmed);
}

export function defaultIsDirectory(candidatePath: string): boolean {
  try {
    return fs.existsSync(candidatePath) && fs.statSync(candidatePath).isDirectory();
  } catch {
    return false;
  }
}

export function resolveAgentDirectory(
  input: ResolveAgentDirectoryInput,
): AgentDirectoryResolution | null {
  const { agent, project, worktrees = [], isDirectory, homeDir } = input;

  const byAgentId = worktrees.find(
    (wt) => wt.agent_id === agent.id && Boolean(wt.path?.trim()),
  );
  if (byAgentId) {
    return {
      path: expandAndResolvePath(byAgentId.path, homeDir),
      source: 'worktree',
    };
  }

  const branch = agent.worktree_branch?.trim();
  if (branch) {
    const byBranch = worktrees.find(
      (wt) => !wt.is_main && wt.branch === branch && Boolean(wt.path?.trim()),
    );
    if (byBranch) {
      return {
        path: expandAndResolvePath(byBranch.path, homeDir),
        source: 'worktree',
      };
    }
  }

  const workingDir = agent.working_directory?.trim();
  if (workingDir) {
    return {
      path: expandAndResolvePath(workingDir, homeDir),
      source: 'working_directory',
    };
  }

  const projectPath = project?.path?.trim()
    ? expandAndResolvePath(project.path, homeDir)
    : '';

  if (agent.use_worktree && projectPath && isDirectory) {
    const conventionalWorktree = path.join(projectPath, '.claude', 'worktrees', `agent-${agent.id}`);
    if (isDirectory(conventionalWorktree)) {
      return {
        path: conventionalWorktree,
        source: 'worktree',
      };
    }
  }

  if (projectPath) {
    return {
      path: projectPath,
      source: 'project',
    };
  }

  return null;
}

export async function resolveValidAgentDirectory(
  options: ResolveValidAgentDirectoryOptions,
): Promise<ValidAgentDirectoryResult> {
  const checkIsDirectory = options.isDirectory ?? defaultIsDirectory;
  let worktrees: readonly KeeraWorktree[] = [];
  try {
    worktrees = await options.getWorktrees();
  } catch {
    worktrees = [];
  }

  const resolution = resolveAgentDirectory({
    agent: options.agent,
    project: options.project,
    worktrees,
    isDirectory: checkIsDirectory,
    homeDir: options.homeDir,
  });

  if (!resolution) {
    return {
      ok: false,
      error: `No directory path is available for agent "${options.agent.name}".`,
    };
  }

  if (!checkIsDirectory(resolution.path)) {
    const kindLabel = resolution.source === 'worktree' ? 'Worktree' : 'Project';
    return {
      ok: false,
      error: `${kindLabel} directory does not exist on disk: ${resolution.path}`,
    };
  }

  return {
    ok: true,
    path: resolution.path,
    source: resolution.source,
  };
}

export async function openAgentDirectory(options: OpenAgentDirectoryOptions): Promise<boolean> {
  const result = await resolveValidAgentDirectory({
    agent: options.agent,
    project: options.project,
    getWorktrees: options.getWorktrees,
    isDirectory: options.isDirectory,
    homeDir: options.homeDir,
  });

  if (!result.ok) {
    options.showError(result.error);
    return false;
  }

  await options.openFolder(result.path);
  return true;
}

export class AgentClickHandler<T extends { agent: { id: number } }> {
  private lastClickedAgentId: number | null = null;
  private lastClickAt = 0;

  constructor(
    private readonly options: {
      onSingleClick: (target: T) => void | Promise<void>;
      onDoubleClick: (target: T) => void | Promise<void>;
      doubleClickWindowMs?: number;
      now?: () => number;
    },
  ) {}

  public async handleClick(target: T): Promise<'single' | 'double'> {
    const now = (this.options.now ?? Date.now)();
    const windowMs = this.options.doubleClickWindowMs ?? DEFAULT_DOUBLE_CLICK_WINDOW_MS;
    const elapsed = now - this.lastClickAt;
    const isDoubleClick =
      this.lastClickedAgentId === target.agent.id && elapsed >= 0 && elapsed <= windowMs;

    if (isDoubleClick) {
      this.reset();
      await this.options.onDoubleClick(target);
      return 'double';
    }

    this.lastClickedAgentId = target.agent.id;
    this.lastClickAt = now;
    await this.options.onSingleClick(target);
    return 'single';
  }

  public reset(): void {
    this.lastClickedAgentId = null;
    this.lastClickAt = 0;
  }
}
