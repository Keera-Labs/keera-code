import * as vscode from 'vscode';
import {
  buildEngineeringManagerItem,
  EngineeringManagerItemDescriptor,
} from '../engineeringManager';
import { KeeraState } from '../state';

export class EngineeringManagerNode extends vscode.TreeItem {
  public readonly kind = 'engineeringManager' as const;

  constructor(descriptor: EngineeringManagerItemDescriptor) {
    super(descriptor.label, vscode.TreeItemCollapsibleState.None);

    this.id = 'engineering-manager:open';
    this.description = descriptor.description;
    this.tooltip = descriptor.tooltip;
    this.contextValue = descriptor.contextValue;
    this.iconPath = new vscode.ThemeIcon(descriptor.icon);
    this.command = {
      command: descriptor.command,
      title: descriptor.commandTitle,
    };
  }
}

export class EngineeringManagerTreeProvider
  implements vscode.TreeDataProvider<EngineeringManagerNode>, vscode.Disposable
{
  private readonly changeEmitter = new vscode.EventEmitter<EngineeringManagerNode | undefined | void>();
  public readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly state: KeeraState,
    private readonly isSessionOpen: () => boolean,
    onDidChangeSessions?: vscode.Event<void>,
  ) {
    this.subscriptions = [state.onDidChange(() => this.changeEmitter.fire())];
    if (onDidChangeSessions) {
      this.subscriptions.push(onDidChangeSessions(() => this.changeEmitter.fire()));
    }
  }

  public getTreeItem(element: EngineeringManagerNode): vscode.TreeItem {
    return element;
  }

  public getChildren(): EngineeringManagerNode[] {
    const descriptor = buildEngineeringManagerItem({
      connected: this.state.connected,
      lastError: this.state.lastError,
      activeSession: this.isSessionOpen(),
    });
    return [new EngineeringManagerNode(descriptor)];
  }

  public dispose(): void {
    for (const subscription of this.subscriptions) {
      subscription.dispose();
    }
    this.changeEmitter.dispose();
  }
}
