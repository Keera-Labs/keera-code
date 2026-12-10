import * as vscode from 'vscode';
import { KeeraState } from '../state';
import { KeeraTask, TaskStatus } from '../types';

export type TasksTreeNode = TaskNode | TasksInfoNode;

export class TaskNode extends vscode.TreeItem {
  public readonly kind = 'task' as const;

  constructor(public readonly task: KeeraTask) {
    super(task.title, vscode.TreeItemCollapsibleState.None);

    const parts: string[] = [task.status];
    if (task.priority) {
      parts.push(task.priority);
    }
    if (task.assignees.length > 0) {
      parts.push(task.assignees.join(', '));
    }

    this.description = parts.join(' · ');
    this.tooltip = new vscode.MarkdownString(
      [
        `**#${task.id} ${task.title}**`,
        `Status: \`${task.status}\``,
        task.branch ? `Branch: \`${task.branch}\`` : '',
        task.body ?? '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    this.contextValue = 'keeraTask';
    this.iconPath = iconForTaskStatus(task.status);
    this.command = {
      command: 'keera.updateTaskStatus',
      title: 'Update Task Status',
      arguments: [this],
    };
  }
}

class TasksInfoNode extends vscode.TreeItem {
  public readonly kind = 'info' as const;

  constructor(label: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('info');
  }
}

function iconForTaskStatus(status: TaskStatus): vscode.ThemeIcon {
  switch (status) {
    case 'in_progress':
      return new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.blue'));
    case 'in_review':
    case 'approved':
      return new vscode.ThemeIcon('git-pull-request', new vscode.ThemeColor('charts.purple'));
    case 'blocked':
    case 'changes_requested':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.orange'));
    case 'done':
    case 'completed':
    case 'merged':
      return new vscode.ThemeIcon('pass', new vscode.ThemeColor('charts.green'));
    case 'cancelled':
      return new vscode.ThemeIcon('circle-slash');
    default:
      return new vscode.ThemeIcon('circle-outline');
  }
}

export class TasksTreeProvider implements vscode.TreeDataProvider<TasksTreeNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<TasksTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly state: KeeraState) {
    this.subscription = state.onDidChange(() => this.changeEmitter.fire());
  }

  public getTreeItem(element: TasksTreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(): TasksTreeNode[] {
    if (!this.state.connected) {
      return [new TasksInfoNode('Disconnected')];
    }
    const project = this.state.getActiveProject();
    if (!project) {
      return [new TasksInfoNode('Select a project to view tasks')];
    }
    if (this.state.tasks.length === 0) {
      return [new TasksInfoNode(`No tasks in ${project.name}`)];
    }
    return this.state.tasks.map((task) => new TaskNode(task));
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}
