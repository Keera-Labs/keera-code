import * as vscode from 'vscode';
import { AgentFileEntry, listDirectoryEntries } from '../agentFiles';
import { resolveValidAgentDirectory } from '../agentFolder';
import { isProjectHidden } from '../projectFilter';
import { KeeraState } from '../state';
import { AgentStatus, KeeraAgent, KeeraProject } from '../types';

export type AgentsTreeNode = ProjectNode | AgentNode | AgentFileNode | MessageNode;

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

    this.id = `project:${project.id}`;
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
    public readonly parent?: ProjectNode,
  ) {
    super(agent.name, vscode.TreeItemCollapsibleState.Collapsed);

    const role = agent.agent_type.replace(/_/g, ' ');
    this.id = `agent:${project.id}:${agent.id}`;
    this.description = `${agent.status} · ${role}`;
    this.tooltip = new vscode.MarkdownString(
      [
        `**${agent.name}** (${role})`,
        `Status: \`${agent.status}\``,
        `Provider: \`${agent.provider}\` · Model: \`${agent.model || 'default'}\``,
        agent.attention_prompt ? `Attention: ${agent.attention_prompt}` : '',
        'Click to open terminal · Expand to browse files in this window · Double-click to open folder in new window',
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

export class AgentFileNode extends vscode.TreeItem {
  public readonly kind = 'file' as const;

  constructor(
    public readonly agent: KeeraAgent,
    public readonly entry: AgentFileEntry,
    public readonly parent: AgentNode | AgentFileNode,
  ) {
    super(
      entry.name,
      entry.isDirectory
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );

    const uri = vscode.Uri.file(entry.path);
    this.id = `agentFile:${agent.id}:${entry.path}`;
    this.resourceUri = uri;
    this.iconPath = entry.isDirectory
      ? vscode.ThemeIcon.Folder
      : vscode.ThemeIcon.File;
    this.tooltip = entry.path;
    this.contextValue = entry.isDirectory ? 'keeraAgentFolder' : 'keeraAgentFile';

    if (!entry.isDirectory) {
      this.command = {
        command: 'vscode.open',
        title: 'Open File',
        arguments: [uri],
      };
    }
  }
}

class MessageNode extends vscode.TreeItem {
  public readonly kind = 'message' as const;

  constructor(
    label: string,
    icon: string,
    command?: vscode.Command,
    public readonly parent?: AgentsTreeNode,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon(icon);
    this.command = command;
  }
}

function iconForAgentStatus(status: AgentStatus): vscode.ThemeIcon {
  switch (status) {
    case 'running':
      return new vscode.ThemeIcon('loading~spin', new vscode.ThemeColor('charts.green'));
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

  public getParent(element: AgentsTreeNode): AgentsTreeNode | undefined {
    if (element.kind === 'project') {
      return undefined;
    }
    return element.parent;
  }

  public async getChildren(element?: AgentsTreeNode): Promise<AgentsTreeNode[]> {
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
          new MessageNode(
            'No agents — click + to spawn one',
            'add',
            {
              command: 'keera.spawnAgent',
              title: 'Spawn Agent',
              arguments: [element],
            },
            element,
          ),
        ];
      }
      return agents.map((agent) => new AgentNode(element.project, agent, element));
    }

    if (element.kind === 'agent') {
      const resolved = await resolveValidAgentDirectory({
        agent: element.agent,
        project: element.project,
        getWorktrees: () => {
          const cached = this.state.worktreesByProject.get(element.project.id);
          return cached ?? this.state.getWorktreesForProject(element.project.id);
        },
      });
      if (!resolved.ok) {
        return [new MessageNode(resolved.error, 'warning', undefined, element)];
      }
      return this.readDirectoryNodes(resolved.path, element.agent, element, 'Empty directory');
    }

    if (element.kind === 'file' && element.entry.isDirectory) {
      return this.readDirectoryNodes(element.entry.path, element.agent, element, 'Empty folder');
    }

    return [];
  }

  private async readDirectoryNodes(
    dirPath: string,
    agent: KeeraAgent,
    parent: AgentNode | AgentFileNode,
    emptyLabel: string,
  ): Promise<AgentsTreeNode[]> {
    try {
      const entries = await listDirectoryEntries(dirPath);
      if (entries.length === 0) {
        return [new MessageNode(emptyLabel, 'info', undefined, parent)];
      }
      return entries.map((entry) => new AgentFileNode(agent, entry, parent));
    } catch {
      return [new MessageNode('Unable to read directory', 'warning', undefined, parent)];
    }
  }

  public dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }
}
