import * as path from 'path';
import * as vscode from 'vscode';
import { expandAndResolvePath, resolveValidAgentDirectory } from '../agentFolder';
import {
  buildGitDecorationUriQuery,
  formatAgentGitViewDescription,
  formatCommitDescription,
  formatCommitRefs,
  formatFileParentDir,
  formatGitChangeStatusLabel,
  getGitChangeDecorationSpec,
  GitChangeKind,
  GitChangesSummary,
  GitCommitEntry,
  GitCommitHistoryResult,
  GitFileChange,
  inspectCommitFiles,
  inspectGitChanges,
  inspectGitCommits,
  KEERA_GIT_DECORATION_SCHEME,
  OPEN_AGENT_GIT_CHANGE_COMMAND,
  OPEN_COMMIT_FILE_DIFF_COMMAND,
  parseGitDecorationUriQuery,
  VIEW_AGENT_GIT_CHANGES_COMMAND,
} from '../agentGitChanges';
import { KeeraState } from '../state';
import { KeeraAgent, KeeraProject } from '../types';

export type AgentGitChangesTreeNode =
  | GitSectionNode
  | GitChangeFileNode
  | GitCommitNode
  | GitCommitFileNode
  | GitMessageNode;

export interface SelectedAgentTarget {
  project: KeeraProject;
  agent: KeeraAgent;
}

function buildFileDecorationUri(absPath: string, kind: GitChangeKind, scope: string): vscode.Uri {
  const normalizedPath = absPath.replace(/\\/g, '/');
  const uriPath = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`;
  return vscode.Uri.from({
    scheme: KEERA_GIT_DECORATION_SCHEME,
    path: uriPath,
    query: buildGitDecorationUriQuery(kind, scope),
  });
}

export class AgentGitDecorationProvider implements vscode.FileDecorationProvider {
  public provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== KEERA_GIT_DECORATION_SCHEME) {
      return undefined;
    }
    const kind = parseGitDecorationUriQuery(uri.query);
    if (!kind) {
      return undefined;
    }
    const spec = getGitChangeDecorationSpec(kind);
    return new vscode.FileDecoration(
      spec.badge,
      spec.tooltip,
      new vscode.ThemeColor(spec.colorId),
    );
  }
}

export class GitSectionNode extends vscode.TreeItem {
  public readonly kind = 'section' as const;

  constructor(
    public readonly section: 'changes' | 'commits',
    label: string,
    description: string,
    icon: string,
    agentId: number,
  ) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.id = `gitSection:${agentId}:${section}`;
    this.description = description;
    this.iconPath = new vscode.ThemeIcon(icon);
    this.contextValue = section === 'changes' ? 'keeraGitChangesSection' : 'keeraGitCommitsSection';
  }
}

export class GitChangeFileNode extends vscode.TreeItem {
  public readonly kind = 'changeFile' as const;

  constructor(
    public readonly change: GitFileChange,
    public readonly repoRoot: string,
    public readonly agentName: string,
    public readonly parent: GitSectionNode,
  ) {
    const fileName = path.basename(change.path);
    super(fileName, vscode.TreeItemCollapsibleState.None);

    const absPath = path.join(repoRoot, change.path);
    this.id = `gitChange:${repoRoot}:${change.kind}:${change.path}`;
    this.description = formatFileParentDir(change.path);
    this.resourceUri = buildFileDecorationUri(absPath, change.kind, 'changes');
    this.iconPath = vscode.ThemeIcon.File;
    this.tooltip = `${change.path}\n${formatGitChangeStatusLabel(change)}`;
    this.contextValue = 'keeraGitChangeFile';
    this.command = {
      command: OPEN_AGENT_GIT_CHANGE_COMMAND,
      title: 'Open Diff',
      arguments: [this],
    };
  }
}

export class GitCommitNode extends vscode.TreeItem {
  public readonly kind = 'commit' as const;

  constructor(
    public readonly commit: GitCommitEntry,
    public readonly repoRoot: string,
    public readonly parent: GitSectionNode,
  ) {
    super(commit.subject, vscode.TreeItemCollapsibleState.Collapsed);

    const refLabels = formatCommitRefs(commit.refs);
    this.id = `gitCommit:${repoRoot}:${commit.hash}`;
    this.description = formatCommitDescription(commit);
    this.iconPath =
      refLabels.length > 0
        ? new vscode.ThemeIcon('git-commit', new vscode.ThemeColor('charts.blue'))
        : new vscode.ThemeIcon('git-commit');
    this.contextValue = 'keeraGitCommit';
    this.tooltip = new vscode.MarkdownString(
      [
        `**${commit.subject}**`,
        `Commit: \`${commit.shortHash}\``,
        commit.author ? `Author: ${commit.author}` : '',
        commit.relativeDate ? `Date: ${commit.relativeDate}` : '',
        refLabels.length > 0 ? `Refs: ${refLabels.map((r) => `\`${r}\``).join(', ')}` : '',
        'Expand to inspect changed files',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  }
}

export class GitCommitFileNode extends vscode.TreeItem {
  public readonly kind = 'commitFile' as const;

  constructor(
    public readonly change: GitFileChange,
    public readonly commit: GitCommitEntry,
    public readonly repoRoot: string,
    public readonly parent: GitCommitNode,
  ) {
    const fileName = path.basename(change.path);
    super(fileName, vscode.TreeItemCollapsibleState.None);

    const absPath = path.join(repoRoot, change.path);
    this.id = `gitCommitFile:${repoRoot}:${commit.hash}:${change.kind}:${change.path}`;
    this.description = formatFileParentDir(change.path);
    this.resourceUri = buildFileDecorationUri(absPath, change.kind, commit.shortHash);
    this.iconPath = vscode.ThemeIcon.File;
    this.tooltip = `${change.path}\n${formatGitChangeStatusLabel(change)} (${commit.shortHash})`;
    this.contextValue = 'keeraGitCommitFile';
    this.command = {
      command: OPEN_COMMIT_FILE_DIFF_COMMAND,
      title: 'Open Commit File Diff',
      arguments: [this],
    };
  }
}

export class GitMessageNode extends vscode.TreeItem {
  public readonly kind = 'message' as const;

  constructor(
    label: string,
    icon: string,
    command?: vscode.Command,
    public readonly parent?: AgentGitChangesTreeNode,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon(icon);
    this.command = command;
  }
}

export class AgentGitChangesTreeProvider
  implements vscode.TreeDataProvider<AgentGitChangesTreeNode>, vscode.Disposable
{
  private readonly changeEmitter = new vscode.EventEmitter<AgentGitChangesTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.changeEmitter.event;

  private readonly stateChangeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeState = this.stateChangeEmitter.event;

  private selectedTarget: SelectedAgentTarget | undefined;
  private resolvedDir: string | undefined;
  private resolutionError: string | undefined;
  private summary: GitChangesSummary | undefined;
  private commitHistory: GitCommitHistoryResult | undefined;
  private loading = false;
  private readonly commitFilesCache = new Map<string, GitFileChange[]>();
  private refreshSequence = 0;

  constructor(private readonly state: KeeraState) {}

  public getSelectedTarget(): SelectedAgentTarget | undefined {
    return this.selectedTarget;
  }

  public getCurrentSummary(): GitChangesSummary | undefined {
    return this.summary;
  }

  public getCurrentDirectory(): string | undefined {
    return this.resolvedDir;
  }

  public getViewDescription(): string | undefined {
    if (!this.selectedTarget) {
      return undefined;
    }
    const branch = this.summary?.ok ? this.summary.branch : null;
    return formatAgentGitViewDescription(this.selectedTarget.agent.name, branch);
  }

  public getChangeCount(): number {
    if (!this.summary?.ok) {
      return 0;
    }
    return this.summary.changes.length;
  }

  public async selectAgent(project: KeeraProject, agent: KeeraAgent): Promise<void> {
    this.selectedTarget = { project, agent };
    this.summary = undefined;
    this.commitHistory = undefined;
    this.resolutionError = undefined;
    this.resolvedDir = undefined;
    this.commitFilesCache.clear();
    await this.refresh();
  }

  public async refresh(): Promise<void> {
    if (!this.selectedTarget) {
      this.changeEmitter.fire();
      this.stateChangeEmitter.fire();
      return;
    }

    const sequence = ++this.refreshSequence;
    const freshProject =
      this.state.getProjectById(this.selectedTarget.project.id) ?? this.selectedTarget.project;
    const freshAgent =
      (this.state.agentsByProject.get(freshProject.id) ?? []).find(
        (a) => a.id === this.selectedTarget!.agent.id,
      ) ?? this.selectedTarget.agent;
    this.selectedTarget = { project: freshProject, agent: freshAgent };

    this.loading = true;
    this.commitFilesCache.clear();
    this.changeEmitter.fire();
    this.stateChangeEmitter.fire();

    const resolved = await resolveValidAgentDirectory({
      agent: freshAgent,
      project: freshProject,
      getWorktrees: () => this.state.getWorktreesForProject(freshProject.id),
    });

    if (sequence !== this.refreshSequence) {
      return;
    }

    if (!resolved.ok) {
      this.loading = false;
      this.resolvedDir = undefined;
      this.resolutionError = resolved.error;
      this.summary = undefined;
      this.commitHistory = undefined;
      this.changeEmitter.fire();
      this.stateChangeEmitter.fire();
      return;
    }

    this.resolvedDir = resolved.path;
    this.resolutionError = undefined;

    const workspaceDir = freshProject.path?.trim()
      ? expandAndResolvePath(freshProject.path)
      : undefined;
    const summary = await inspectGitChanges(resolved.path, { workspaceDir });

    if (sequence !== this.refreshSequence) {
      return;
    }

    this.summary = summary;
    if (summary.ok) {
      const commitHistory = await inspectGitCommits(
        summary.repoRoot,
        summary.baseCommit,
        summary.baseBranch,
      );
      if (sequence !== this.refreshSequence) {
        return;
      }
      this.commitHistory = commitHistory;
    } else {
      this.commitHistory = undefined;
    }

    this.loading = false;
    this.changeEmitter.fire();
    this.stateChangeEmitter.fire();
  }

  public getTreeItem(element: AgentGitChangesTreeNode): vscode.TreeItem {
    return element;
  }

  public getParent(element: AgentGitChangesTreeNode): AgentGitChangesTreeNode | undefined {
    if (element.kind === 'section') {
      return undefined;
    }
    return element.parent;
  }

  public async getChildren(element?: AgentGitChangesTreeNode): Promise<AgentGitChangesTreeNode[]> {
    if (!element) {
      if (!this.selectedTarget) {
        return [
          new GitMessageNode(
            'Click Git Changes on an agent to inspect changes & commits',
            'git-compare',
            {
              command: VIEW_AGENT_GIT_CHANGES_COMMAND,
              title: 'Select Agent for Git Changes',
            },
          ),
        ];
      }

      if (this.loading && !this.summary && !this.resolutionError) {
        return [new GitMessageNode('Loading git changes...', 'sync~spin')];
      }

      if (this.resolutionError) {
        return [new GitMessageNode(this.resolutionError, 'warning')];
      }

      if (!this.summary) {
        return [new GitMessageNode('No git data available', 'info')];
      }

      if (!this.summary.ok) {
        return [new GitMessageNode(this.summary.error, 'warning')];
      }

      const changesDescription = this.summary.baseBranch
        ? `${this.summary.changes.length} · vs ${this.summary.baseBranch}`
        : `${this.summary.changes.length}`;
      const commitCount = this.commitHistory?.commits.length ?? 0;
      const commitsDescription =
        this.commitHistory?.scope === 'branch' && this.commitHistory.baseLabel
          ? `${commitCount} · since ${this.commitHistory.baseLabel}`
          : `${commitCount}`;

      return [
        new GitSectionNode(
          'changes',
          'Changes',
          changesDescription,
          'git-compare',
          this.selectedTarget.agent.id,
        ),
        new GitSectionNode(
          'commits',
          'Commits',
          commitsDescription,
          'history',
          this.selectedTarget.agent.id,
        ),
      ];
    }

    if (element.kind === 'section') {
      if (!this.summary?.ok || !this.selectedTarget) {
        return [];
      }

      if (element.section === 'changes') {
        if (this.summary.changes.length === 0) {
          return [new GitMessageNode('No changes', 'check', undefined, element)];
        }
        return this.summary.changes.map(
          (change) =>
            new GitChangeFileNode(
              change,
              this.summary!.ok ? this.summary!.repoRoot : '',
              this.selectedTarget!.agent.name,
              element,
            ),
        );
      }

      const commits = this.commitHistory?.commits ?? [];
      if (commits.length === 0) {
        return [new GitMessageNode('No commits yet', 'info', undefined, element)];
      }
      return commits.map(
        (commit) => new GitCommitNode(commit, this.summary!.ok ? this.summary!.repoRoot : '', element),
      );
    }

    if (element.kind === 'commit') {
      let files = this.commitFilesCache.get(element.commit.hash);
      if (!files) {
        files = await inspectCommitFiles(element.repoRoot, element.commit);
        this.commitFilesCache.set(element.commit.hash, files);
      }
      if (files.length === 0) {
        return [new GitMessageNode('No file changes in this commit', 'info', undefined, element)];
      }
      return files.map(
        (change) => new GitCommitFileNode(change, element.commit, element.repoRoot, element),
      );
    }

    return [];
  }

  public dispose(): void {
    this.changeEmitter.dispose();
    this.stateChangeEmitter.dispose();
  }
}
