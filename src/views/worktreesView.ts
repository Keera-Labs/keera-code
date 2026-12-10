import * as path from 'path';
import * as vscode from 'vscode';
import { KeeraState } from '../state';
import { KeeraWorktree } from '../types';

export type WorktreesTreeNode = WorktreeNode | WorktreesInfoNode;

export class WorktreeNode extends vscode.TreeItem {
  public readonly kind = 'worktree' as const;

  constructor(public readonly worktree: KeeraWorktree) {
    const label = worktree.agent_name
      ? `${worktree.agent_name} (${path.basename(worktree.path)})`
      : worktree.is_main
        ? `main (${path.basename(worktree.path)})`
        : path.basename(worktree.path);
    super(label, vscode.TreeItemCollapsibleState.None);

    this.description = worktree.branch ?? (worktree.detached ? 'detached' : '');
    this.tooltip = `${worktree.path}\nBranch: ${worktree.branch ?? 'detached'}`;
    this.contextValue = 'keeraWorktree';
    this.iconPath = new vscode.ThemeIcon(worktree.is_main ? 'repo' : 'git-branch');
    this.command = {
      command: 'keera.openWorktree',
      title: 'Open Worktree in New Window',
      arguments: [this],
    };
  }
}

class WorktreesInfoNode extends vscode.TreeItem {
  public readonly kind = 'info' as const;

  constructor(label: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('info');
  }
}

export class WorktreesTreeProvider
  implements vscode.TreeDataProvider<WorktreesTreeNode>, vscode.Disposable
{
  private readonly changeEmitter = new vscode.EventEmitter<WorktreesTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly state: KeeraState) {
    this.subscription = state.onDidChange(() => this.changeEmitter.fire());
  }

  public getTreeItem(element: WorktreesTreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(): WorktreesTreeNode[] {
    if (!this.state.connected) {
      return [new WorktreesInfoNode('Disconnected')];
    }
    const project = this.state.getActiveProject();
    if (!project) {
      return [new WorktreesInfoNode('Select a project to view worktrees')];
    }
    if (this.state.worktrees.length === 0) {
      return [new WorktreesInfoNode(`No worktrees in ${project.name}`)];
    }
    return this.state.worktrees.map((worktree) => new WorktreeNode(worktree));
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}
