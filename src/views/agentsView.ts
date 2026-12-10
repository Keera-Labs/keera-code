import * as vscode from 'vscode';
import { isProjectHidden } from '../projectFilter';
import { KeeraState } from '../state';
import { AgentStatus, KeeraAgent, KeeraProject } from '../types';

export type AgentsTreeNode = ProjectNode | AgentNode | MessageNode;

export class ProjectNode extends vscode.TreeItem {
  public readonly kind = 'project' as const;

  constructor(
    public readonly project: KeeraProject,
    agents: KeeraAgent[],
    isActive: boolean,
  ) {
    super(
      project.name,
      isActive
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed,
    );

    const running = agents.filter((a) => a.status === 'running').length;
    const needsInput = agents.filter((a) => a.status === 'needs_input').length;
    const isHidden = isProjectHidden(project);

    const parts: string[] = [];
    if (isActive) {
      parts.push('active');
    }
    if (isHidden) {
      parts.push('hidden');
    }
    if (running > 0) {
      parts.push(`${running} running`);
    }
    if (needsInput > 0) {
      parts.push(`${needsInput} needs input`);
    }
    if (parts.length === 0) {
      parts.push(`${agents.length} agent${agents.length === 1 ? '' : 's'}`);
    }

    this.description = parts.join(' · ');
    this.tooltip = isHidden
      ? `${project.name} (hidden)\n${project.path}`
      : `${project.name}\n${project.path}`;
    this.contextValue = isHidden ? 'keeraHiddenProject' : 'keeraProject';
    this.iconPath = new vscode.ThemeIcon(
      isHidden ? 'eye-closed' : isActive ? 'folder-active' : 'folder',
    );
  }
}

export class AgentNode extends vscode.TreeItem {
  public readonly kind = 'agent' as const;

  constructor(
    public readonly project: KeeraProject,
    public readonly agent: KeeraAgent,
  ) {
    super(agent.name, vscode.TreeItemCollapsibleState.None);

    const role = agent.agent_type.replace(/_/g, ' ');
    this.description = `${agent.status} · ${role}`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**${agent.name}** (${role})`,
        `Status: \`${agent.status}\``,
        `Provider: \`${agent.provider}\` · Model: \`${agent.model || 'default'}\``,
        agent.attention_prompt ? `Attention: ${agent.attention_prompt}` : '',
        'Click to open terminal · Double-click to open folder in VS Code',
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
    this.contextValue = 'keeraAgent';
    this.iconPath = iconForAgentStatus(agent.status);
    this.command = {
      command: 'keera.handleAgentClick',
      title: 'Open Agent Terminal',
      arguments: [this],
    };
  }
}

class MessageNode extends vscode.TreeItem {
  public readonly kind = 'message' as const;

  constructor(label: string, icon: string, command?: vscode.Command) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon(icon);
    this.command = command;
  }
}

function iconForAgentStatus(status: AgentStatus): vscode.ThemeIcon {
  switch (status) {
    case 'running':
      return new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.green'));
    case 'needs_input':
      return new vscode.ThemeIcon('bell-dot', new vscode.ThemeColor('charts.yellow'));
    case 'waiting':
      return new vscode.ThemeIcon('clock', new vscode.ThemeColor('charts.blue'));
    default:
      return new vscode.ThemeIcon('hubot');
  }
}

export class AgentsTreeProvider implements vscode.TreeDataProvider<AgentsTreeNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<AgentsTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this.changeEmitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly state: KeeraState) {
    this.subscription = state.onDidChange(() => this.changeEmitter.fire());
  }

  public getTreeItem(element: AgentsTreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: AgentsTreeNode): AgentsTreeNode[] {
    if (!this.state.connected) {
      return [
        new MessageNode(
          this.state.lastError ?? 'Keera server not reachable',
          'plug',
          {
            command: 'keera.configureServer',
            title: 'Configure Server URL',
          },
        ),
      ];
    }

    if (!element) {
      const searchQuery = this.state.projectSearchQuery.trim();
      const filteredProjects = this.state.getFilteredSidebarProjects();
      if (filteredProjects.length === 0) {
        if (searchQuery) {
          return [
            new MessageNode(
              `No projects matching "${searchQuery}" — click to clear search`,
              'close',
              {
                command: 'keera.clearProjectSearch',
                title: 'Clear Project Search',
              },
            ),
          ];
        }
        if (this.state.projects.length > 0) {
          return [
            new MessageNode('All projects are hidden — click to search', 'search', {
              command: 'keera.searchProjects',
              title: 'Search Projects',
            }),
          ];
        }
        return [new MessageNode('No projects found in Keera', 'info')];
      }
      return filteredProjects.map((project) => {
        const agents = this.state.agentsByProject.get(project.id) ?? [];
        const isActive = project.id === this.state.activeProjectId;
        return new ProjectNode(project, agents, isActive);
      });
    }

    if (element.kind === 'project') {
      const agents = this.state.agentsByProject.get(element.project.id) ?? [];
      if (agents.length === 0) {
        return [
          new MessageNode('No agents — click + to spawn one', 'add', {
            command: 'keera.spawnAgent',
            title: 'Spawn Agent',
            arguments: [element],
          }),
        ];
      }
      return agents.map((agent) => new AgentNode(element.project, agent));
    }

    return [];
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}
