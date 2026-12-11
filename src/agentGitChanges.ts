import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const KEERA_GIT_SCHEME = 'keera-git';
export const VIEW_AGENT_GIT_CHANGES_COMMAND = 'keera.viewAgentGitChanges';

const GIT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const BASE_BRANCH_CANDIDATES = ['origin/main', 'main', 'origin/master', 'master'];

export type GitChangeKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'unmerged';

export type GitChangeScope = 'working_tree' | 'committed';

export interface GitFileChange {
  path: string;
  originalPath?: string;
  kind: GitChangeKind;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  scope: GitChangeScope;
  baseRef?: string;
  baseLabel?: string;
}

export type GitChangesSummary =
  | {
      ok: true;
      repoRoot: string;
      branch: string | null;
      baseBranch: string | null;
      workingTreeChanges: GitFileChange[];
      committedChanges: GitFileChange[];
    }
  | {
      ok: false;
      error: string;
    };

export interface GitExecResult {
  stdout: string;
  stderr: string;
}

export type GitExecFn = (args: string[], cwd: string) => Promise<GitExecResult>;

export interface GitContentQuery {
  repoRoot: string;
  ref: string;
  filePath: string;
  empty: boolean;
}

export type DiffSideSpec =
  | { type: 'file'; absPath: string }
  | { type: 'git'; repoRoot: string; ref: string; filePath: string; empty: boolean };

export type AgentChangeOpenSpec =
  | { action: 'open'; absPath: string }
  | { action: 'diff'; left: DiffSideSpec; right: DiffSideSpec; title: string };

export async function defaultExecGit(args: string[], cwd: string): Promise<GitExecResult> {
  const { stdout, stderr } = await execFileAsync('git', args, {
    cwd,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    encoding: 'utf8',
  });
  return {
    stdout: stdout ?? '',
    stderr: stderr ?? '',
  };
}

function classifyStatusCodes(indexStatus: string, worktreeStatus: string): GitChangeKind {
  if (indexStatus === '?' && worktreeStatus === '?') {
    return 'untracked';
  }
  const unmergedPairs = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
  if (unmergedPairs.has(`${indexStatus}${worktreeStatus}`)) {
    return 'unmerged';
  }
  if (indexStatus === 'R' || worktreeStatus === 'R') {
    return 'renamed';
  }
  if (indexStatus === 'C' || worktreeStatus === 'C') {
    return 'copied';
  }
  if (indexStatus === 'A' && worktreeStatus !== 'D') {
    return 'added';
  }
  if (worktreeStatus === 'D' || indexStatus === 'D') {
    return 'deleted';
  }
  return 'modified';
}

export function parseGitStatusPorcelainZ(output: string): GitFileChange[] {
  if (!output) {
    return [];
  }

  const tokens = output.split('\0');
  const changes: GitFileChange[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) {
      continue;
    }

    const indexStatus = entry[0];
    const worktreeStatus = entry[1];
    const filePath = entry.slice(3);
    if (!filePath || indexStatus === '!' || worktreeStatus === '!') {
      continue;
    }

    let originalPath: string | undefined;
    if (indexStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'R' || worktreeStatus === 'C') {
      const nextToken = tokens[i + 1];
      if (nextToken) {
        originalPath = nextToken;
        i += 1;
      }
    }

    const kind = classifyStatusCodes(indexStatus, worktreeStatus);
    const staged = indexStatus !== ' ' && indexStatus !== '?';
    const unstaged = worktreeStatus !== ' ' && worktreeStatus !== '?';

    changes.push({
      path: filePath,
      originalPath,
      kind,
      indexStatus,
      worktreeStatus,
      staged,
      unstaged,
      scope: 'working_tree',
    });
  }

  return changes;
}

export function parseGitNameStatusZ(
  output: string,
  baseRef: string,
  baseLabel: string,
): GitFileChange[] {
  if (!output) {
    return [];
  }

  const tokens = output.split('\0');
  const changes: GitFileChange[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const statusToken = tokens[i];
    if (!statusToken) {
      continue;
    }
    const statusCode = statusToken[0];

    if (statusCode === 'R' || statusCode === 'C') {
      const originalPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      if (!originalPath || !newPath) {
        continue;
      }
      changes.push({
        path: newPath,
        originalPath,
        kind: statusCode === 'R' ? 'renamed' : 'copied',
        indexStatus: statusCode,
        worktreeStatus: ' ',
        staged: false,
        unstaged: false,
        scope: 'committed',
        baseRef,
        baseLabel,
      });
      continue;
    }

    const filePath = tokens[i + 1];
    i += 1;
    if (!filePath) {
      continue;
    }

    let kind: GitChangeKind = 'modified';
    if (statusCode === 'A') {
      kind = 'added';
    } else if (statusCode === 'D') {
      kind = 'deleted';
    } else if (statusCode === 'U') {
      kind = 'unmerged';
    }

    changes.push({
      path: filePath,
      kind,
      indexStatus: statusCode,
      worktreeStatus: ' ',
      staged: false,
      unstaged: false,
      scope: 'committed',
      baseRef,
      baseLabel,
    });
  }

  return changes;
}

export function formatGitChangeStatusLabel(change: GitFileChange): string {
  const baseNames: Record<GitChangeKind, string> = {
    added: 'Added',
    modified: 'Modified',
    deleted: 'Deleted',
    renamed: 'Renamed',
    copied: 'Copied',
    untracked: 'Untracked',
    unmerged: 'Conflicted',
  };

  const parts: string[] = [baseNames[change.kind]];

  if (change.scope === 'working_tree') {
    if (change.staged && change.unstaged) {
      parts.push('staged & unstaged');
    } else if (change.staged) {
      parts.push('staged');
    }
  } else if (change.baseLabel) {
    parts.push(`vs ${change.baseLabel}`);
  }

  if (change.originalPath) {
    parts.push(`from ${change.originalPath}`);
  }

  return parts.join(' · ');
}

export function iconForGitChangeKind(kind: GitChangeKind): string {
  switch (kind) {
    case 'added':
      return 'diff-added';
    case 'deleted':
      return 'diff-removed';
    case 'renamed':
    case 'copied':
      return 'diff-renamed';
    case 'untracked':
      return 'file-add';
    case 'unmerged':
      return 'warning';
    default:
      return 'diff-modified';
  }
}

export function buildGitContentUriQuery(params: {
  repoRoot: string;
  ref: string;
  filePath: string;
  empty?: boolean;
}): string {
  const searchParams = new URLSearchParams({
    repo: params.repoRoot,
    ref: params.ref,
    path: params.filePath,
  });
  if (params.empty) {
    searchParams.set('empty', '1');
  }
  return searchParams.toString();
}

export function parseGitContentUriQuery(query: string): GitContentQuery | null {
  const searchParams = new URLSearchParams(query);
  const repoRoot = searchParams.get('repo') ?? '';
  const ref = searchParams.get('ref') ?? '';
  const filePath = searchParams.get('path') ?? '';
  const empty = searchParams.get('empty') === '1';

  if (empty) {
    return { repoRoot, ref, filePath, empty: true };
  }

  if (!repoRoot || !ref || !filePath) {
    return null;
  }

  return { repoRoot, ref, filePath, empty: false };
}

function isSafeGitRef(ref: string): boolean {
  return Boolean(ref) && !ref.startsWith('-') && !ref.includes('\0') && !/\s/.test(ref);
}

function isSafeGitPath(filePath: string): boolean {
  return Boolean(filePath) && !filePath.includes('\0');
}

export async function readGitFileAtRef(
  repoRoot: string,
  ref: string,
  filePath: string,
  execGit: GitExecFn = defaultExecGit,
): Promise<string> {
  if (!isSafeGitRef(ref) || !isSafeGitPath(filePath)) {
    return '';
  }

  try {
    const normalizedGitPath = filePath.replace(/\\/g, '/');
    const result = await execGit(['show', `${ref}:${normalizedGitPath}`], repoRoot);
    return result.stdout;
  } catch {
    return '';
  }
}

export function buildDiffDescriptor(
  change: GitFileChange,
  repoRoot: string,
  agentName: string,
): AgentChangeOpenSpec {
  const absPath = path.join(repoRoot, change.path);
  const fileName = path.basename(change.path);

  if (change.scope === 'working_tree' && change.kind === 'untracked') {
    return { action: 'open', absPath };
  }

  if (change.scope === 'working_tree') {
    const headPath = change.originalPath ?? change.path;
    const left: DiffSideSpec =
      change.kind === 'added'
        ? { type: 'git', repoRoot, ref: 'HEAD', filePath: change.path, empty: true }
        : { type: 'git', repoRoot, ref: 'HEAD', filePath: headPath, empty: false };

    const right: DiffSideSpec =
      change.kind === 'deleted'
        ? { type: 'git', repoRoot, ref: 'HEAD', filePath: change.path, empty: true }
        : { type: 'file', absPath };

    const suffix =
      change.kind === 'added'
        ? 'Added'
        : change.kind === 'deleted'
          ? 'Deleted'
          : 'HEAD ↔ Working Tree';

    return {
      action: 'diff',
      left,
      right,
      title: `${fileName} (${suffix} — ${agentName})`,
    };
  }

  const baseRef = change.baseRef ?? 'HEAD';
  const baseLabel = change.baseLabel ?? baseRef;
  const oldPath = change.originalPath ?? change.path;

  const left: DiffSideSpec =
    change.kind === 'added'
      ? { type: 'git', repoRoot, ref: baseRef, filePath: change.path, empty: true }
      : { type: 'git', repoRoot, ref: baseRef, filePath: oldPath, empty: false };

  const right: DiffSideSpec =
    change.kind === 'deleted'
      ? { type: 'git', repoRoot, ref: 'HEAD', filePath: change.path, empty: true }
      : { type: 'git', repoRoot, ref: 'HEAD', filePath: change.path, empty: false };

  return {
    action: 'diff',
    left,
    right,
    title: `${fileName} (${baseLabel} ↔ HEAD — ${agentName})`,
  };
}

async function resolveBaseMergeCommit(
  repoRoot: string,
  branch: string | null,
  execGit: GitExecFn,
): Promise<{ mergeBase: string; label: string } | null> {
  if (!branch || branch === 'main' || branch === 'master') {
    return null;
  }

  for (const candidate of BASE_BRANCH_CANDIDATES) {
    try {
      const mergeBaseResult = await execGit(['merge-base', candidate, 'HEAD'], repoRoot);
      const mergeBase = mergeBaseResult.stdout.trim();
      if (mergeBase) {
        return { mergeBase, label: candidate };
      }
    } catch {
      continue;
    }
  }

  return null;
}

export async function inspectGitChanges(
  dirPath: string,
  execGit: GitExecFn = defaultExecGit,
): Promise<GitChangesSummary> {
  let repoRoot: string;
  try {
    const topLevel = await execGit(['rev-parse', '--show-toplevel'], dirPath);
    repoRoot = topLevel.stdout.trim();
    if (!repoRoot) {
      return {
        ok: false,
        error: `Directory is not a valid git repository: ${dirPath}`,
      };
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/not a git repository/i.test(detail)) {
      return {
        ok: false,
        error: `Directory is not a git repository: ${dirPath}`,
      };
    }
    return {
      ok: false,
      error: `Unable to inspect git repository at ${dirPath}: ${detail}`,
    };
  }

  let branch: string | null = null;
  try {
    const branchResult = await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
    const trimmed = branchResult.stdout.trim();
    if (trimmed && trimmed !== 'HEAD') {
      branch = trimmed;
    }
  } catch {
    branch = null;
  }

  let workingTreeChanges: GitFileChange[] = [];
  try {
    const statusResult = await execGit(['status', '--porcelain=v1', '-z', '-uall'], repoRoot);
    workingTreeChanges = parseGitStatusPorcelainZ(statusResult.stdout);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: `Failed to read git status: ${detail}`,
    };
  }

  let baseBranch: string | null = null;
  let committedChanges: GitFileChange[] = [];
  const baseInfo = await resolveBaseMergeCommit(repoRoot, branch, execGit);
  if (baseInfo) {
    baseBranch = baseInfo.label;
    try {
      const diffResult = await execGit(
        ['diff', '--name-status', '-z', `${baseInfo.mergeBase}..HEAD`],
        repoRoot,
      );
      committedChanges = parseGitNameStatusZ(diffResult.stdout, baseInfo.mergeBase, baseInfo.label);
    } catch {
      committedChanges = [];
    }
  }

  return {
    ok: true,
    repoRoot,
    branch,
    baseBranch,
    workingTreeChanges,
    committedChanges,
  };
}
