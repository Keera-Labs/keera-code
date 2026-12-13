import * as fs from 'fs';
import * as path from 'path';
import { defaultIsDirectory, expandAndResolvePath } from './agentFolder';
import { defaultExecGit, GitExecFn, parseGitStatusPorcelainZ } from './agentGitChanges';
import { KeeraWorktree } from './types';

export const DELETE_WORKTREE_COMMAND = 'keera.deleteWorktree';
export const WORKTREE_CONTEXT_VALUE = 'keeraWorktree';
export const MAIN_WORKTREE_CONTEXT_VALUE = 'keeraMainWorktree';

export type WorktreeDirtyCheckResult =
  | { status: 'clean'; changeCount: 0 }
  | { status: 'dirty'; changeCount: number }
  | { status: 'missing' }
  | { status: 'unknown'; error: string };

export type WorktreeRemoveErrorKind = 'locked' | 'dirty' | 'missing' | 'main' | 'git_error';

export type RemoveWorktreeResult =
  | { ok: true }
  | { ok: false; kind: WorktreeRemoveErrorKind; error: string };

export type DeleteWorktreeFlowResult =
  | { status: 'deleted'; forced: boolean }
  | { status: 'cancelled' }
  | { status: 'blocked_main' }
  | { status: 'error'; reason: WorktreeRemoveErrorKind | 'missing_repo_root'; error: string };

export interface ConfirmAndDeleteWorktreeOptions {
  worktree: KeeraWorktree;
  mainRepoRoot: string | null;
  confirm: (message: string, confirmLabel: string) => Promise<boolean>;
  refresh: () => Promise<void>;
  showInfo: (message: string) => void;
  showWarning: (message: string) => void;
  showError: (message: string) => void;
  execGit?: GitExecFn;
  isDirectory?: (candidatePath: string) => boolean;
  homeDir?: string;
}

export function formatWorktreeDisplayName(worktree: KeeraWorktree): string {
  const baseName = path.basename(worktree.path) || worktree.path;
  if (worktree.agent_name) {
    return `${worktree.agent_name} (${baseName})`;
  }
  if (worktree.is_main) {
    return `main (${baseName})`;
  }
  return baseName;
}

export function resolveMainRepoRoot(
  worktrees: readonly KeeraWorktree[],
  projectPath?: string | null,
  homeDir?: string,
): string | null {
  const mainWorktree = worktrees.find((wt) => wt.is_main && Boolean(wt.path?.trim()));
  if (mainWorktree) {
    return expandAndResolvePath(mainWorktree.path, homeDir);
  }
  if (projectPath?.trim()) {
    return expandAndResolvePath(projectPath, homeDir);
  }
  return null;
}

function canonicalizeIfPossible(resolvedPath: string): string {
  try {
    return fs.realpathSync(resolvedPath);
  } catch {
    return resolvedPath;
  }
}

export function isMainWorktreeTarget(
  worktree: KeeraWorktree,
  mainRepoRoot: string | null,
  homeDir?: string,
): boolean {
  if (worktree.is_main) {
    return true;
  }
  if (!mainRepoRoot || !worktree.path?.trim()) {
    return false;
  }
  const resolvedWorktree = expandAndResolvePath(worktree.path, homeDir);
  const resolvedMain = expandAndResolvePath(mainRepoRoot, homeDir);
  if (resolvedWorktree === resolvedMain) {
    return true;
  }
  return canonicalizeIfPossible(resolvedWorktree) === canonicalizeIfPossible(resolvedMain);
}

function extractGitErrorDetail(error: unknown): string {
  if (error && typeof error === 'object') {
    const maybeStderr = (error as { stderr?: unknown }).stderr;
    if (typeof maybeStderr === 'string' && maybeStderr.trim()) {
      return maybeStderr.trim();
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return String(error ?? 'Unknown git error');
}

export function classifyWorktreeRemoveError(error: unknown): {
  kind: WorktreeRemoveErrorKind;
  message: string;
} {
  const detail = extractGitErrorDetail(error);
  if (/locked/i.test(detail)) {
    return {
      kind: 'locked',
      message: 'Worktree is locked. Unlock it first with "git worktree unlock".',
    };
  }
  if (/contains modified or untracked files|is dirty/i.test(detail)) {
    return {
      kind: 'dirty',
      message: 'Worktree has uncommitted changes. Confirm force deletion to discard them.',
    };
  }
  if (/main working tree/i.test(detail)) {
    return {
      kind: 'main',
      message: 'Cannot delete the main working tree.',
    };
  }
  if (/is not a working tree|does not exist|no such file/i.test(detail)) {
    return {
      kind: 'missing',
      message: 'Worktree is missing or no longer registered in git.',
    };
  }
  return {
    kind: 'git_error',
    message: detail,
  };
}

export async function inspectWorktreeDirtyState(
  worktreePath: string,
  options: {
    execGit?: GitExecFn;
    isDirectory?: (candidatePath: string) => boolean;
    homeDir?: string;
  } = {},
): Promise<WorktreeDirtyCheckResult> {
  const execGit = options.execGit ?? defaultExecGit;
  const checkIsDirectory = options.isDirectory ?? defaultIsDirectory;
  const resolvedPath = expandAndResolvePath(worktreePath, options.homeDir);

  if (!resolvedPath || !checkIsDirectory(resolvedPath)) {
    return { status: 'missing' };
  }

  try {
    const statusResult = await execGit(['status', '--porcelain=v1', '-z', '-uall'], resolvedPath);
    const changes = parseGitStatusPorcelainZ(statusResult.stdout);
    if (changes.length > 0) {
      return { status: 'dirty', changeCount: changes.length };
    }
    return { status: 'clean', changeCount: 0 };
  } catch (error) {
    return {
      status: 'unknown',
      error: extractGitErrorDetail(error),
    };
  }
}

export async function removeGitWorktree(
  repoRoot: string,
  worktreePath: string,
  options: {
    force?: boolean;
    execGit?: GitExecFn;
    homeDir?: string;
  } = {},
): Promise<RemoveWorktreeResult> {
  const execGit = options.execGit ?? defaultExecGit;
  const resolvedRepoRoot = expandAndResolvePath(repoRoot, options.homeDir);
  const resolvedWorktreePath = expandAndResolvePath(worktreePath, options.homeDir);

  if (!resolvedRepoRoot || resolvedRepoRoot.includes('\0')) {
    return {
      ok: false,
      kind: 'git_error',
      error: 'Invalid main repository path.',
    };
  }
  if (!resolvedWorktreePath || resolvedWorktreePath.includes('\0')) {
    return {
      ok: false,
      kind: 'missing',
      error: 'Invalid worktree path.',
    };
  }

  const args = options.force
    ? ['worktree', 'remove', '--force', '--', resolvedWorktreePath]
    : ['worktree', 'remove', '--', resolvedWorktreePath];

  try {
    await execGit(args, resolvedRepoRoot);
    return { ok: true };
  } catch (error) {
    const classified = classifyWorktreeRemoveError(error);
    return {
      ok: false,
      kind: classified.kind,
      error: classified.message,
    };
  }
}

export async function confirmAndDeleteWorktree(
  options: ConfirmAndDeleteWorktreeOptions,
): Promise<DeleteWorktreeFlowResult> {
  const execGit = options.execGit ?? defaultExecGit;
  const checkIsDirectory = options.isDirectory ?? defaultIsDirectory;
  const { worktree, mainRepoRoot, homeDir } = options;
  const displayName = formatWorktreeDisplayName(worktree);

  if (isMainWorktreeTarget(worktree, mainRepoRoot, homeDir)) {
    options.showWarning('Cannot delete the main working tree.');
    return { status: 'blocked_main' };
  }

  const resolvedMainRoot = mainRepoRoot ? expandAndResolvePath(mainRepoRoot, homeDir) : '';
  if (!resolvedMainRoot || !checkIsDirectory(resolvedMainRoot)) {
    const error = 'Unable to locate the main repository root for this worktree.';
    options.showError(error);
    return { status: 'error', reason: 'missing_repo_root', error };
  }

  if (worktree.locked) {
    const error = `Worktree "${displayName}" is locked and cannot be deleted. Unlock it first with "git worktree unlock".`;
    options.showError(error);
    return { status: 'error', reason: 'locked', error };
  }

  const resolvedWorktreePath = expandAndResolvePath(worktree.path, homeDir);
  const dirtyCheck = await inspectWorktreeDirtyState(resolvedWorktreePath, {
    execGit,
    isDirectory: checkIsDirectory,
    homeDir,
  });

  if (dirtyCheck.status === 'missing') {
    const error = `Worktree directory does not exist on disk: ${resolvedWorktreePath}`;
    options.showError(error);
    return { status: 'error', reason: 'missing', error };
  }

  const branchSuffix = worktree.branch ? ` (${worktree.branch})` : '';
  let forced = false;
  let removeResult: RemoveWorktreeResult;

  if (dirtyCheck.status === 'dirty') {
    const changeLabel =
      dirtyCheck.changeCount === 1
        ? '1 uncommitted change'
        : `${dirtyCheck.changeCount} uncommitted changes`;
    const confirmed = await options.confirm(
      `Worktree "${displayName}"${branchSuffix} has ${changeLabel}. Deleting it will permanently discard those changes.\n\nPath: ${resolvedWorktreePath}`,
      'Force Delete',
    );
    if (!confirmed) {
      return { status: 'cancelled' };
    }
    forced = true;
    removeResult = await removeGitWorktree(resolvedMainRoot, resolvedWorktreePath, {
      force: true,
      execGit,
      homeDir,
    });
  } else {
    const confirmed = await options.confirm(
      `Delete worktree "${displayName}"${branchSuffix}?\n\nPath: ${resolvedWorktreePath}`,
      'Delete',
    );
    if (!confirmed) {
      return { status: 'cancelled' };
    }
    removeResult = await removeGitWorktree(resolvedMainRoot, resolvedWorktreePath, {
      force: false,
      execGit,
      homeDir,
    });

    if (!removeResult.ok && removeResult.kind === 'dirty') {
      const forceConfirmed = await options.confirm(
        `Worktree "${displayName}"${branchSuffix} has uncommitted changes. Force deleting it will permanently discard those changes.\n\nPath: ${resolvedWorktreePath}`,
        'Force Delete',
      );
      if (!forceConfirmed) {
        return { status: 'cancelled' };
      }
      forced = true;
      removeResult = await removeGitWorktree(resolvedMainRoot, resolvedWorktreePath, {
        force: true,
        execGit,
        homeDir,
      });
    }
  }

  if (!removeResult.ok) {
    options.showError(`Failed to delete worktree "${displayName}": ${removeResult.error}`);
    return { status: 'error', reason: removeResult.kind, error: removeResult.error };
  }

  await options.refresh();
  options.showInfo(`Deleted worktree "${displayName}".`);
  return { status: 'deleted', forced };
}
