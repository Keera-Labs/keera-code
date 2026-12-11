import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const KEERA_GIT_SCHEME = 'keera-git';
export const KEERA_GIT_DECORATION_SCHEME = 'keera-git-change';
export const AGENT_GIT_CHANGES_VIEW_ID = 'keera.agentGitChangesView';
export const VIEW_AGENT_GIT_CHANGES_COMMAND = 'keera.viewAgentGitChanges';
export const COMMIT_AGENT_GIT_CHANGES_COMMAND = 'keera.commitAgentGitChanges';
export const OPEN_ALL_AGENT_GIT_DIFFS_COMMAND = 'keera.openAllAgentGitDiffs';
export const REFRESH_AGENT_GIT_CHANGES_COMMAND = 'keera.refreshAgentGitChanges';
export const OPEN_AGENT_GIT_CHANGE_COMMAND = 'keera.openAgentGitChange';
export const OPEN_COMMIT_FILE_DIFF_COMMAND = 'keera.openCommitFileDiff';

const GIT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const DEFAULT_BRANCH_COMMIT_LIMIT = 50;
const DEFAULT_RECENT_COMMIT_LIMIT = 20;
const GIT_LOG_FORMAT = '%H%x1f%h%x1f%P%x1f%s%x1f%an%x1f%ar%x1f%D%x1e';
const FALLBACK_BASE_BRANCHES = [
  'origin/main',
  'main',
  'origin/dev',
  'dev',
  'origin/master',
  'master',
];

export type GitChangeKind =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'untracked'
  | 'unmerged';

export interface GitFileChange {
  path: string;
  originalPath?: string;
  kind: GitChangeKind;
  baseRef?: string;
  baseLabel?: string;
}

export type GitChangesSummary =
  | {
      ok: true;
      repoRoot: string;
      branch: string | null;
      baseBranch: string | null;
      baseCommit: string | null;
      changes: GitFileChange[];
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

export interface InspectGitChangesOptions {
  workspaceDir?: string;
  execGit?: GitExecFn;
}

export interface GitContentQuery {
  repoRoot: string;
  ref: string;
  filePath: string;
  empty: boolean;
}

export type DiffSideSpec =
  | { type: 'file'; absPath: string }
  | { type: 'git'; repoRoot: string; ref: string; filePath: string; empty: boolean };

export interface DiffEntryDescriptor {
  labelAbsPath: string;
  left: DiffSideSpec;
  right: DiffSideSpec;
  title: string;
}

export interface PresentAgentGitChangesOptions {
  agentName: string;
  summary: GitChangesSummary;
  openMultiDiff: (title: string, entries: DiffEntryDescriptor[]) => Promise<void>;
  openSingleDiff: (entry: DiffEntryDescriptor) => Promise<void>;
  pickChange: (
    changes: GitFileChange[],
    title: string,
    placeHolder: string,
  ) => Promise<GitFileChange | undefined>;
  showInfo: (message: string) => void;
  showWarning: (message: string) => void;
}

export type PresentAgentGitChangesResult =
  | { status: 'error' }
  | { status: 'empty' }
  | { status: 'opened_multi_diff'; count: number }
  | { status: 'opened_single_diff'; count: number }
  | { status: 'cancelled' };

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

    changes.push({
      path: filePath,
      originalPath,
      kind: classifyStatusCodes(indexStatus, worktreeStatus),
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
      baseRef,
      baseLabel,
    });
  }

  return changes;
}

export function parseGitUntrackedZ(
  output: string,
  baseRef?: string,
  baseLabel?: string,
): GitFileChange[] {
  if (!output) {
    return [];
  }

  const changes: GitFileChange[] = [];
  for (const filePath of output.split('\0')) {
    if (!filePath) {
      continue;
    }
    changes.push({
      path: filePath,
      kind: 'untracked',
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

  if (change.baseLabel && change.kind !== 'untracked') {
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
): DiffEntryDescriptor {
  const absPath = path.join(repoRoot, change.path);
  const fileName = path.basename(change.path);
  const baseRef = change.baseRef ?? 'HEAD';
  const baseLabel = change.baseLabel ?? 'base';
  const oldPath = change.originalPath ?? change.path;

  const isNewFile = change.kind === 'added' || change.kind === 'untracked' || !change.baseRef;
  const left: DiffSideSpec = isNewFile
    ? { type: 'git', repoRoot, ref: baseRef, filePath: change.path, empty: true }
    : { type: 'git', repoRoot, ref: baseRef, filePath: oldPath, empty: false };

  const right: DiffSideSpec =
    change.kind === 'deleted'
      ? { type: 'git', repoRoot, ref: baseRef, filePath: change.path, empty: true }
      : { type: 'file', absPath };

  const suffix =
    change.kind === 'added' || change.kind === 'untracked'
      ? 'Added'
      : change.kind === 'deleted'
        ? 'Deleted'
        : `${baseLabel} ↔ Working Tree`;

  return {
    labelAbsPath: absPath,
    left,
    right,
    title: `${fileName} (${suffix} — ${agentName})`,
  };
}

export function buildMultiDiffTitle(
  agentName: string,
  summary: Extract<GitChangesSummary, { ok: true }>,
): string {
  if (summary.baseBranch && summary.branch && summary.branch !== summary.baseBranch) {
    return `Git Changes — ${agentName} (${summary.baseBranch} ↔ ${summary.branch})`;
  }
  if (summary.baseBranch) {
    return `Git Changes — ${agentName} (${summary.baseBranch} ↔ Working Tree)`;
  }
  if (summary.branch) {
    return `Git Changes — ${agentName} (${summary.branch})`;
  }
  return `Git Changes — ${agentName}`;
}

export async function presentAgentGitChanges(
  options: PresentAgentGitChangesOptions,
): Promise<PresentAgentGitChangesResult> {
  const { agentName, summary, openMultiDiff, openSingleDiff, pickChange, showInfo, showWarning } =
    options;

  if (!summary.ok) {
    showWarning(summary.error);
    return { status: 'error' };
  }

  if (summary.changes.length === 0) {
    const branchSuffix = summary.branch ? ` (${summary.branch})` : '';
    showInfo(`No git changes found for "${agentName}"${branchSuffix}.`);
    return { status: 'empty' };
  }

  const entries = summary.changes.map((change) =>
    buildDiffDescriptor(change, summary.repoRoot, agentName),
  );
  const title = buildMultiDiffTitle(agentName, summary);

  try {
    await openMultiDiff(title, entries);
    return { status: 'opened_multi_diff', count: entries.length };
  } catch {
    if (entries.length === 1) {
      await openSingleDiff(entries[0]);
      return { status: 'opened_single_diff', count: 1 };
    }

    const picked = await pickChange(
      summary.changes,
      title,
      `${summary.changes.length} changed files — select a file to open diff`,
    );
    if (!picked) {
      return { status: 'cancelled' };
    }

    const entry = buildDiffDescriptor(picked, summary.repoRoot, agentName);
    await openSingleDiff(entry);
    return { status: 'opened_single_diff', count: 1 };
  }
}

interface BaseCandidate {
  ref: string;
  label: string;
}

function addCandidate(candidates: BaseCandidate[], seen: Set<string>, ref: string, label = ref): void {
  const trimmedRef = ref.trim();
  if (!trimmedRef || seen.has(trimmedRef)) {
    return;
  }
  seen.add(trimmedRef);
  candidates.push({ ref: trimmedRef, label: label.trim() || trimmedRef });
}

async function resolveBaseCandidates(
  repoRoot: string,
  workspaceDir: string | undefined,
  execGit: GitExecFn,
): Promise<BaseCandidate[]> {
  const candidates: BaseCandidate[] = [];
  const seen = new Set<string>();

  if (workspaceDir) {
    try {
      const wsBranchResult = await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], workspaceDir);
      const wsBranch = wsBranchResult.stdout.trim();
      if (wsBranch && wsBranch !== 'HEAD') {
        addCandidate(candidates, seen, wsBranch, wsBranch);
        addCandidate(candidates, seen, `origin/${wsBranch}`, `origin/${wsBranch}`);
      } else if (wsBranch === 'HEAD') {
        const wsHeadResult = await execGit(['rev-parse', 'HEAD'], workspaceDir);
        const wsHead = wsHeadResult.stdout.trim();
        if (wsHead) {
          addCandidate(candidates, seen, wsHead, wsHead.slice(0, 7));
        }
      }
    } catch {
    }
  }

  try {
    const originHeadResult = await execGit(
      ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      repoRoot,
    );
    const originHead = originHeadResult.stdout.trim();
    if (originHead) {
      addCandidate(candidates, seen, originHead, originHead);
    }
  } catch {
  }

  for (const fallback of FALLBACK_BASE_BRANCHES) {
    addCandidate(candidates, seen, fallback, fallback);
  }

  addCandidate(candidates, seen, 'HEAD', 'HEAD');
  return candidates;
}

async function resolveBaseMergeCommit(
  repoRoot: string,
  workspaceDir: string | undefined,
  execGit: GitExecFn,
): Promise<{ mergeBase: string; label: string } | null> {
  let headSha: string;
  try {
    const headResult = await execGit(['rev-parse', '--verify', 'HEAD'], repoRoot);
    headSha = headResult.stdout.trim();
    if (!headSha) {
      return null;
    }
  } catch {
    return null;
  }

  const candidates = await resolveBaseCandidates(repoRoot, workspaceDir, execGit);
  for (const candidate of candidates) {
    try {
      const mergeBaseResult = await execGit(['merge-base', candidate.ref, 'HEAD'], repoRoot);
      const mergeBase = mergeBaseResult.stdout.trim();
      if (mergeBase) {
        return { mergeBase, label: candidate.label };
      }
    } catch {
      continue;
    }
  }

  return { mergeBase: headSha, label: 'HEAD' };
}

export async function inspectGitChanges(
  dirPath: string,
  options: InspectGitChangesOptions = {},
): Promise<GitChangesSummary> {
  const execGit = options.execGit ?? defaultExecGit;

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

  const baseInfo = await resolveBaseMergeCommit(repoRoot, options.workspaceDir, execGit);
  if (!baseInfo) {
    try {
      const statusResult = await execGit(['status', '--porcelain=v1', '-z', '-uall'], repoRoot);
      return {
        ok: true,
        repoRoot,
        branch,
        baseBranch: null,
        baseCommit: null,
        changes: parseGitStatusPorcelainZ(statusResult.stdout),
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        error: `Failed to read git status: ${detail}`,
      };
    }
  }

  let trackedChanges: GitFileChange[] = [];
  try {
    const diffResult = await execGit(
      ['diff', '--name-status', '-M', '-z', baseInfo.mergeBase],
      repoRoot,
    );
    trackedChanges = parseGitNameStatusZ(diffResult.stdout, baseInfo.mergeBase, baseInfo.label);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: `Failed to compute git diff against ${baseInfo.label}: ${detail}`,
    };
  }

  let untrackedChanges: GitFileChange[] = [];
  try {
    const untrackedResult = await execGit(
      ['ls-files', '--others', '--exclude-standard', '-z'],
      repoRoot,
    );
    untrackedChanges = parseGitUntrackedZ(
      untrackedResult.stdout,
      baseInfo.mergeBase,
      baseInfo.label,
    );
  } catch {
    untrackedChanges = [];
  }

  const seenPaths = new Set(trackedChanges.map((change) => change.path));
  const changes: GitFileChange[] = [
    ...trackedChanges,
    ...untrackedChanges.filter((change) => !seenPaths.has(change.path)),
  ];

  return {
    ok: true,
    repoRoot,
    branch,
    baseBranch: baseInfo.label,
    baseCommit: baseInfo.mergeBase,
    changes,
  };
}

export interface GitCommitEntry {
  hash: string;
  shortHash: string;
  parentHash: string | null;
  subject: string;
  author: string;
  relativeDate: string;
  refs: string[];
}

export interface GitCommitHistoryResult {
  commits: GitCommitEntry[];
  scope: 'branch' | 'recent';
  baseLabel: string | null;
}

export interface InspectGitCommitsOptions {
  execGit?: GitExecFn;
  branchLimit?: number;
  recentLimit?: number;
}

export type CommitWorktreeResult =
  | { ok: true; shortHash: string; subject: string }
  | { ok: false; reason: 'empty_message' | 'nothing_to_commit' | 'git_error'; error: string };

export interface GitChangeDecorationSpec {
  badge: string;
  colorId: string;
  tooltip: string;
}

const VALID_GIT_CHANGE_KINDS = new Set<GitChangeKind>([
  'added',
  'modified',
  'deleted',
  'renamed',
  'copied',
  'untracked',
  'unmerged',
]);

export function getGitChangeDecorationSpec(kind: GitChangeKind): GitChangeDecorationSpec {
  switch (kind) {
    case 'added':
      return {
        badge: 'A',
        colorId: 'gitDecoration.addedResourceForeground',
        tooltip: 'Added',
      };
    case 'deleted':
      return {
        badge: 'D',
        colorId: 'gitDecoration.deletedResourceForeground',
        tooltip: 'Deleted',
      };
    case 'renamed':
      return {
        badge: 'R',
        colorId: 'gitDecoration.renamedResourceForeground',
        tooltip: 'Renamed',
      };
    case 'copied':
      return {
        badge: 'C',
        colorId: 'gitDecoration.addedResourceForeground',
        tooltip: 'Copied',
      };
    case 'untracked':
      return {
        badge: 'U',
        colorId: 'gitDecoration.untrackedResourceForeground',
        tooltip: 'Untracked',
      };
    case 'unmerged':
      return {
        badge: '!',
        colorId: 'gitDecoration.conflictingResourceForeground',
        tooltip: 'Conflicted',
      };
    default:
      return {
        badge: 'M',
        colorId: 'gitDecoration.modifiedResourceForeground',
        tooltip: 'Modified',
      };
  }
}

export function buildGitDecorationUriQuery(kind: GitChangeKind, scope?: string): string {
  const params = new URLSearchParams({ kind });
  if (scope) {
    params.set('scope', scope);
  }
  return params.toString();
}

export function parseGitDecorationUriQuery(query: string): GitChangeKind | null {
  const kind = new URLSearchParams(query).get('kind');
  if (!kind || !VALID_GIT_CHANGE_KINDS.has(kind as GitChangeKind)) {
    return null;
  }
  return kind as GitChangeKind;
}

export function formatAgentGitViewDescription(agentName: string, branch: string | null): string {
  return branch ? `${agentName} · ${branch}` : agentName;
}

export function formatFileParentDir(filePath: string): string {
  const dirName = path.dirname(filePath);
  if (!dirName || dirName === '.') {
    return '';
  }
  return dirName;
}

export function formatCommitRefs(refs: string[]): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];

  for (const rawRef of refs) {
    const trimmed = rawRef.trim();
    if (!trimmed) {
      continue;
    }
    const cleaned = trimmed.startsWith('HEAD -> ') ? trimmed.slice('HEAD -> '.length).trim() : trimmed;
    if (!cleaned || cleaned === 'origin/HEAD') {
      continue;
    }
    const localEquivalent = cleaned.startsWith('origin/') ? cleaned.slice('origin/'.length) : cleaned;
    if (seen.has(cleaned) || (cleaned.startsWith('origin/') && seen.has(localEquivalent))) {
      continue;
    }
    seen.add(cleaned);
    labels.push(cleaned);
  }

  return labels;
}

export function formatCommitDescription(commit: GitCommitEntry): string {
  const refLabels = formatCommitRefs(commit.refs).slice(0, 2);
  const meta = commit.relativeDate
    ? `${commit.shortHash} · ${commit.relativeDate}`
    : commit.shortHash;
  if (refLabels.length > 0) {
    return `[${refLabels.join(', ')}] ${meta}`;
  }
  return meta;
}

export function parseGitLogOutput(output: string): GitCommitEntry[] {
  if (!output) {
    return [];
  }

  const commits: GitCommitEntry[] = [];
  for (const rawRecord of output.split('\x1e')) {
    const record = rawRecord.replace(/^\r?\n+/, '').replace(/\r?\n+$/, '');
    if (!record) {
      continue;
    }

    const fields = record.split('\x1f');
    if (fields.length < 6) {
      continue;
    }

    const [hash, shortHash, parentsRaw, subject, author, relativeDate, refsRaw = ''] = fields;
    if (!hash || !shortHash) {
      continue;
    }

    const parentTokens = parentsRaw.trim().split(/\s+/).filter(Boolean);
    const parentHash = parentTokens.length > 0 ? parentTokens[0] : null;
    const refs = refsRaw
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);

    commits.push({
      hash: hash.trim(),
      shortHash: shortHash.trim(),
      parentHash,
      subject: subject.trim() || '(no commit message)',
      author: author.trim(),
      relativeDate: relativeDate.trim(),
      refs,
    });
  }

  return commits;
}

export async function inspectGitCommits(
  repoRoot: string,
  baseCommit: string | null,
  baseLabel: string | null,
  options: InspectGitCommitsOptions = {},
): Promise<GitCommitHistoryResult> {
  const execGit = options.execGit ?? defaultExecGit;
  const branchLimit = options.branchLimit ?? DEFAULT_BRANCH_COMMIT_LIMIT;
  const recentLimit = options.recentLimit ?? DEFAULT_RECENT_COMMIT_LIMIT;

  if (baseCommit && isSafeGitRef(baseCommit)) {
    try {
      const rangeResult = await execGit(
        [
          'log',
          `--max-count=${branchLimit}`,
          `--format=${GIT_LOG_FORMAT}`,
          `${baseCommit}..HEAD`,
        ],
        repoRoot,
      );
      const branchCommits = parseGitLogOutput(rangeResult.stdout);
      if (branchCommits.length > 0) {
        return {
          commits: branchCommits,
          scope: 'branch',
          baseLabel,
        };
      }
    } catch {
    }
  }

  try {
    const recentResult = await execGit(
      ['log', `--max-count=${recentLimit}`, `--format=${GIT_LOG_FORMAT}`, 'HEAD'],
      repoRoot,
    );
    return {
      commits: parseGitLogOutput(recentResult.stdout),
      scope: 'recent',
      baseLabel,
    };
  } catch {
    return {
      commits: [],
      scope: 'recent',
      baseLabel,
    };
  }
}

export async function inspectCommitFiles(
  repoRoot: string,
  commit: GitCommitEntry,
  options: { execGit?: GitExecFn } = {},
): Promise<GitFileChange[]> {
  if (!isSafeGitRef(commit.hash)) {
    return [];
  }
  const execGit = options.execGit ?? defaultExecGit;
  try {
    const result = await execGit(
      ['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', '-z', '--root', commit.hash],
      repoRoot,
    );
    const parentRef = commit.parentHash ?? '';
    const parentLabel = commit.parentHash ? commit.parentHash.slice(0, 7) : 'empty';
    return parseGitNameStatusZ(result.stdout, parentRef, parentLabel);
  } catch {
    return [];
  }
}

export function buildCommitFileDiffDescriptor(
  change: GitFileChange,
  commit: GitCommitEntry,
  repoRoot: string,
): DiffEntryDescriptor {
  const absPath = path.join(repoRoot, change.path);
  const fileName = path.basename(change.path);
  const oldPath = change.originalPath ?? change.path;

  const isAddedOrRoot = change.kind === 'added' || !commit.parentHash;
  const left: DiffSideSpec = isAddedOrRoot
    ? { type: 'git', repoRoot, ref: commit.hash, filePath: change.path, empty: true }
    : { type: 'git', repoRoot, ref: commit.parentHash!, filePath: oldPath, empty: false };

  const right: DiffSideSpec =
    change.kind === 'deleted'
      ? { type: 'git', repoRoot, ref: commit.hash, filePath: change.path, empty: true }
      : { type: 'git', repoRoot, ref: commit.hash, filePath: change.path, empty: false };

  const suffix =
    change.kind === 'added'
      ? `${commit.shortHash} · Added`
      : change.kind === 'deleted'
        ? `${commit.shortHash} · Deleted`
        : commit.shortHash;

  return {
    labelAbsPath: absPath,
    left,
    right,
    title: `${fileName} (${suffix})`,
  };
}

function extractGitErrorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const record = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
    if (typeof record.stderr === 'string' && record.stderr.trim()) {
      return record.stderr.trim();
    }
    if (typeof record.stdout === 'string' && record.stdout.trim()) {
      return record.stdout.trim();
    }
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
  }
  return String(error);
}

export async function commitWorktreeChanges(
  repoRoot: string,
  message: string,
  execGit: GitExecFn = defaultExecGit,
): Promise<CommitWorktreeResult> {
  const trimmed = message.trim();
  if (!trimmed) {
    return {
      ok: false,
      reason: 'empty_message',
      error: 'Commit message cannot be empty.',
    };
  }

  try {
    const statusResult = await execGit(['status', '--porcelain=v1', '-z', '-uall'], repoRoot);
    if (!statusResult.stdout.trim()) {
      return {
        ok: false,
        reason: 'nothing_to_commit',
        error: 'No uncommitted changes to commit in this worktree.',
      };
    }

    await execGit(['add', '-A'], repoRoot);
    await execGit(['commit', '-m', trimmed], repoRoot);

    let shortHash = '';
    try {
      const revResult = await execGit(['rev-parse', '--short', 'HEAD'], repoRoot);
      shortHash = revResult.stdout.trim();
    } catch {
      shortHash = '';
    }

    return {
      ok: true,
      shortHash,
      subject: trimmed.split(/\r?\n/)[0],
    };
  } catch (error) {
    return {
      ok: false,
      reason: 'git_error',
      error: extractGitErrorMessage(error),
    };
  }
}
