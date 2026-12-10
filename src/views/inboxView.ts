import * as vscode from 'vscode';
import { KeeraState } from '../state';
import { KeeraQuestion } from '../types';

export type InboxTreeNode = QuestionNode | EmptyInboxNode;

export class QuestionNode extends vscode.TreeItem {
  public readonly kind = 'question' as const;

  constructor(public readonly question: KeeraQuestion) {
    const title = question.header || question.question || 'Agent needs input';
    super(title, vscode.TreeItemCollapsibleState.None);

    const who = [question.project_name, question.agent_name].filter(Boolean).join(' / ');
    this.description = who || `Agent #${question.agent_id}`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**${question.kind === 'permission' ? 'Permission Request' : 'Agent Question'}**`,
        who ? `From: \`${who}\`` : '',
        question.question,
        question.detail ? `\`\`\`\n${question.detail}\n\`\`\`` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    this.contextValue = 'keeraQuestion';
    this.iconPath = new vscode.ThemeIcon(
      question.kind === 'permission' ? 'shield' : 'question',
      new vscode.ThemeColor('charts.yellow'),
    );
    this.command = {
      command: 'keera.answerQuestion',
      title: 'Answer Inbox Item',
      arguments: [this],
    };
  }
}

class EmptyInboxNode extends vscode.TreeItem {
  public readonly kind = 'empty' as const;

  constructor(label: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('check');
  }
}

export class InboxTreeProvider implements vscode.TreeDataProvider<InboxTreeNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<InboxTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly state: KeeraState) {
    this.subscription = state.onDidChange(() => this.changeEmitter.fire());
  }

  public getTreeItem(element: InboxTreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(): InboxTreeNode[] {
    if (!this.state.connected) {
      return [new EmptyInboxNode('Disconnected')];
    }
    if (this.state.pendingQuestions.length === 0) {
      return [new EmptyInboxNode('Inbox clear')];
    }
    return this.state.pendingQuestions.map((question) => new QuestionNode(question));
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}
