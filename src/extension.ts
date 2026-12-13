import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { confirmAndDeleteAgent } from './agentFiles';
import {
  AgentClickHandler,
  openAgentDirectory,
  resolveValidAgentDirectory,
} from './agentFolder';
import {
  AGENT_GIT_CHANGES_VIEW_ID,
  buildCommitFileDiffDescriptor,
  buildDiffDescriptor,
  buildGitContentUriQuery,
  COMMIT_AGENT_GIT_CHANGES_COMMAND,
  commitWorktreeChanges,
  DiffEntryDescriptor,
  DiffSideSpec,
  formatGitChangeStatusLabel,
  GitChangesSummary,
  GitFileChange,
  iconForGitChangeKind,
  KEERA_GIT_SCHEME,
  OPEN_AGENT_GIT_CHANGE_COMMAND,
  OPEN_ALL_AGENT_GIT_DIFFS_COMMAND,
  OPEN_COMMIT_FILE_DIFF_COMMAND,
  parseGitContentUriQuery,
  presentAgentGitChanges,
  readGitFileAtRef,
  REFRESH_AGENT_GIT_CHANGES_COMMAND,
  VIEW_AGENT_GIT_CHANGES_COMMAND,
} from './agentGitChanges';
import {
  OPEN_FOLDER_SAME_WINDOW_OPTIONS,
  SWITCH_AGENT_WORKSPACE_COMMAND,
  switchCurrentWorkspaceToAgent,
} from './agentWorkspace';
import {
  AgentTarget,
  REFERENCE_SELECTION_COMMAND,
  referenceSelectionInAgent,
} from './codeReference';
import { getKeeraConfig, isLoopbackHost, validateServerUrl } from './config';
import { ENGINEERING_MANAGER_VIEW_ID } from './engineeringManager';
import { KeeraClient } from './keeraClient';
import {
  AGENT_TERMINAL_ACTIVE_CONTEXT,
  AgentTerminalTarget,
  executeProjectCommandFlow,
  RUN_PROJECT_COMMAND_ID,
} from './projectCommands';
import { OPEN_SETTINGS_COMMAND } from './settings';
import { KeeraSettingsPanel } from './settingsPanel';
import { SidebarSocket } from './sidebarSocket';
import { KeeraState } from './state';
import { KeeraTerminalManager } from './terminalBridge';
import { AgentType, KeeraAgent, KeeraProject, TaskComplexity, TaskStatus } from './types';
import { AgentNode, AgentsTreeProvider, ProjectNode } from './views/agentsView';
import {
  AgentGitChangesTreeProvider,
  AgentGitDecorationProvider,
  GitChangeFileNode,
  GitCommitFileNode,
} from './views/agentGitChangesView';
import { EngineeringManagerTreeProvider } from './views/engineeringManagerView';
import { InboxTreeProvider, QuestionNode } from './views/inboxView';
import { TaskNode, TasksTreeProvider } from './views/tasksView';
import { WorktreeNode, WorktreesTreeProvider } from './views/worktreesView';
import {
  confirmAndDeleteWorktree,
  DELETE_WORKTREE_COMMAND,
  formatWorktreeDisplayName,
  resolveMainRepoRoot,
} from './worktreeActions';

const AGENT_TYPE_OPTIONS: Array<{ label: string; value: AgentType; description: string }> = [
  { label: 'Software Engineer', value: 'software_engineer', description: 'Coding, bug fixes, implementation' },
  { label: 'Frontend Engineer', value: 'software_engineer_frontend', description: 'Frontend-only implementation' },
  { label: 'PM', value: 'pm', description: 'Coordinate workstreams across agents' },
  { label: 'Reviewer', value: 'reviewer', description: 'PR review and approval' },
  { label: 'QA', value: 'qa', description: 'Testing and browser QA' },
];

const PROVIDER_OPTIONS = [
  { label: 'claude', description: 'Claude Code' },
  { label: 'codex', description: 'Codex CLI' },
  { label: 'gemini', description: 'Gemini CLI' },
];

const COMPLEXITY_OPTIONS: Array<{ label: string; value: TaskComplexity; description: string }> = [
  { label: 'medium', value: 'medium', description: 'Balanced default' },
  { label: 'easy', value: 'easy', description: 'Fast / lightweight model' },
  { label: 'hard', value: 'hard', description: 'Deep reasoning model' },
];

const TASK_STATUS_OPTIONS: TaskStatus[] = [
  'pending',
  'in_progress',
  'blocked',
  'in_review',
  'approved',
  'changes_requested',
  'done',
  'cancelled',
];

export function activate(context: vscode.ExtensionContext): void {
  let config = safeReadConfig();
  const client = new KeeraClient(config.serverUrl);
  const state = new KeeraState(client);
  const settingsPanel = new KeeraSettingsPanel();
  const terminalManager = new KeeraTerminalManager(
    () => client.getServerUrl(),
    () => {
      void state.refresh();
    },
  );

  const engineeringManagerProvider = new EngineeringManagerTreeProvider(
    state,
    () => terminalManager.isEngineeringManagerOpen(),
    terminalManager.onDidChangeSessions,
  );
  const agentsProvider = new AgentsTreeProvider(state);
  const agentGitChangesProvider = new AgentGitChangesTreeProvider(state);
  const agentGitDecorationProvider = new AgentGitDecorationProvider();
  const inboxProvider = new InboxTreeProvider(state);
  const tasksProvider = new TasksTreeProvider(state);
  const worktreesProvider = new WorktreesTreeProvider(state);

  const engineeringManagerView = vscode.window.createTreeView(ENGINEERING_MANAGER_VIEW_ID, {
    treeDataProvider: engineeringManagerProvider,
  });
  const agentsView = vscode.window.createTreeView('keera.agentsView', {
    treeDataProvider: agentsProvider,
    showCollapseAll: true,
  });
  const agentGitChangesView = vscode.window.createTreeView(AGENT_GIT_CHANGES_VIEW_ID, {
    treeDataProvider: agentGitChangesProvider,
    showCollapseAll: true,
  });
  const gitDecorationProviderSub = vscode.window.registerFileDecorationProvider(
    agentGitDecorationProvider,
  );
  const inboxView = vscode.window.createTreeView('keera.inboxView', {
    treeDataProvider: inboxProvider,
  });
  const tasksView = vscode.window.createTreeView('keera.tasksView', {
    treeDataProvider: tasksProvider,
  });
  const worktreesView = vscode.window.createTreeView('keera.worktreesView', {
    treeDataProvider: worktreesProvider,
  });

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'keera.refresh';
  statusBar.show();

  const updateChrome = () => {
    const searchQuery = state.projectSearchQuery.trim();
    agentsView.description = searchQuery ? `Search: "${searchQuery}"` : undefined;
    void vscode.commands.executeCommand(
      'setContext',
      'keera.projectSearchActive',
      Boolean(searchQuery),
    );

    const activeProject = state.getActiveProject();
    tasksView.description = activeProject ? activeProject.name : undefined;
    worktreesView.description = activeProject ? activeProject.name : undefined;

    updateGitChangesChrome();

    const pendingCount = state.pendingQuestions.length;
    inboxView.badge =
      pendingCount > 0
        ? { value: pendingCount, tooltip: `${pendingCount} pending inbox item(s)` }
        : undefined;

    if (!state.connected) {
      statusBar.text = '$(plug) Keera: Offline';
      statusBar.tooltip = state.lastError ?? 'Click to retry connecting to Keera';
      statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      return;
    }

    const runningCount = state.getRunningAgentCount();
    const parts = [`${runningCount} running`];
    if (pendingCount > 0) {
      parts.push(`${pendingCount} inbox`);
    }
    statusBar.text = `$(hubot) Keera: ${parts.join(' · ')}`;
    statusBar.tooltip = `Connected to ${client.getServerUrl()} (click to refresh)`;
    statusBar.backgroundColor =
      pendingCount > 0
        ? new vscode.ThemeColor('statusBarItem.warningBackground')
        : undefined;
  };

  const updateGitChangesChrome = () => {
    agentGitChangesView.description = agentGitChangesProvider.getViewDescription();
    const changeCount = agentGitChangesProvider.getChangeCount();
    agentGitChangesView.badge =
      changeCount > 0
        ? {
            value: changeCount,
            tooltip: `${changeCount} changed file${changeCount === 1 ? '' : 's'}`,
          }
        : undefined;
  };

  const stateSub = state.onDidChange(updateChrome);
  const gitChangesStateSub = agentGitChangesProvider.onDidChangeState(updateGitChangesChrome);

  const updateAgentTerminalContext = () => {
    void vscode.commands.executeCommand(
      'setContext',
      AGENT_TERMINAL_ACTIVE_CONTEXT,
      Boolean(terminalManager.getActiveAgentSession()),
    );
  };
  const activeTerminalSub = vscode.window.onDidChangeActiveTerminal(updateAgentTerminalContext);
  const terminalSessionsSub = terminalManager.onDidChangeSessions(updateAgentTerminalContext);

  const sidebarSocket = new SidebarSocket(() => client.getServerUrl(), {
    onChanges: (changes) => {
      void state.applySidebarChanges(changes);
    },
    onConnected: () => {
      void state.refresh();
    },
    onDisconnected: (reason) => {
      state.markLiveUpdatesDisconnected(reason);
    },
  });

  const configSub = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('keera')) {
      config = safeReadConfig();
      client.setServerUrl(config.serverUrl);
      warnIfInsecureRemoteUrl(config.serverUrl);
      sidebarSocket.restart();
      void state.refresh();
    }
  });

  const gitContentChanged = new vscode.EventEmitter<vscode.Uri>();
  const gitContentProviderSub = vscode.workspace.registerTextDocumentContentProvider(
    KEERA_GIT_SCHEME,
    {
      onDidChange: gitContentChanged.event,
      async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
        const parsed = parseGitContentUriQuery(uri.query);
        if (!parsed || parsed.empty) {
          return '';
        }
        return readGitFileAtRef(parsed.repoRoot, parsed.ref, parsed.filePath);
      },
    },
  );

  const openAgentFolder = async (node: AgentNode): Promise<void> => {
    await openAgentDirectory({
      agent: node.agent,
      project: node.project,
      getWorktrees: () => state.getWorktreesForProject(node.project.id),
      openFolder: async (dirPath) => {
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dirPath), true);
      },
      showError: (message) => {
        vscode.window.showErrorMessage(message);
      },
    });
  };

  const switchAgentWorkspace = async (project: KeeraProject, agent: KeeraAgent): Promise<void> => {
    await switchCurrentWorkspaceToAgent({
      agent,
      project,
      getWorktrees: () => state.getWorktreesForProject(project.id),
      getCurrentWorkspaceFolders: () =>
        (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      openFolderInCurrentWindow: async (dirPath) => {
        await vscode.commands.executeCommand(
          'vscode.openFolder',
          vscode.Uri.file(dirPath),
          OPEN_FOLDER_SAME_WINDOW_OPTIONS,
        );
      },
      showInfo: (message) => {
        vscode.window.showInformationMessage(message);
      },
      showError: (message) => {
        vscode.window.showErrorMessage(message);
      },
    });
  };

  const agentClickHandler = new AgentClickHandler<AgentNode>({
    onSingleClick: (node) => {
      terminalManager.openAgentTerminal(node.project, node.agent);
    },
    onDoubleClick: async (node) => {
      await openAgentFolder(node);
    },
  });

  const commands: vscode.Disposable[] = [
    vscode.commands.registerCommand('keera.refresh', async () => {
      sidebarSocket.reconnectNow();
      await state.refresh();
    }),

    vscode.commands.registerCommand('keera.searchProjects', async () => {
      const input = await vscode.window.showInputBox({
        title: 'Search Keera Projects',
        prompt: 'Filter projects by name, slug, or path (includes hidden projects). Leave empty to clear.',
        placeHolder: 'Type project name, slug, or path...',
        value: state.projectSearchQuery,
      });
      if (input === undefined) {
        return;
      }
      state.setProjectSearchQuery(input);
    }),

    vscode.commands.registerCommand('keera.clearProjectSearch', () => {
      state.clearProjectSearch();
    }),

    vscode.commands.registerCommand('keera.hideProject', async (node?: ProjectNode) => {
      let target = node?.project;
      if (!target) {
        const visibleProjects = state.getVisibleProjects();
        if (visibleProjects.length === 0) {
          vscode.window.showInformationMessage('No visible Keera projects to hide.');
          return;
        }
        const picked = await vscode.window.showQuickPick(
          visibleProjects.map((project) => ({
            label: project.name,
            description: project.path,
            project,
          })),
          { placeHolder: 'Select a project to hide from the sidebar' },
        );
        target = picked?.project;
      }
      if (!target) {
        return;
      }
      try {
        await state.setProjectHidden(target.id, true);
      } catch (error) {
        showError('Failed to hide project', error);
      }
    }),

    vscode.commands.registerCommand('keera.unhideProject', async (node?: ProjectNode) => {
      let target = node?.project;
      if (!target) {
        const hiddenProjects = state.getHiddenProjects();
        if (hiddenProjects.length === 0) {
          vscode.window.showInformationMessage('No hidden Keera projects to unhide.');
          return;
        }
        const picked = await vscode.window.showQuickPick(
          hiddenProjects.map((project) => ({
            label: project.name,
            description: project.path,
            project,
          })),
          { placeHolder: 'Select a hidden project to restore to the sidebar' },
        );
        target = picked?.project;
      }
      if (!target) {
        return;
      }
      try {
        await state.setProjectHidden(target.id, false);
      } catch (error) {
        showError('Failed to unhide project', error);
      }
    }),

    vscode.commands.registerCommand('keera.selectProject', async (node?: ProjectNode) => {
      if (node?.project) {
        await state.setActiveProject(node.project.id);
        return;
      }
      if (state.projects.length === 0) {
        vscode.window.showInformationMessage('No Keera projects available.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        state.projects.map((project) => ({
          label: project.name,
          description: project.hidden ? `${project.path} · hidden` : project.path,
          project,
        })),
        { placeHolder: 'Select active Keera project' },
      );
      if (picked) {
        await state.setActiveProject(picked.project.id);
      }
    }),

    vscode.commands.registerCommand('keera.handleAgentClick', async (node?: AgentNode) => {
      if (node?.project && node?.agent) {
        await agentClickHandler.handleClick(node);
        return;
      }
      await pickAndOpenAgentTerminal(state, terminalManager);
    }),

    vscode.commands.registerCommand(SWITCH_AGENT_WORKSPACE_COMMAND, async (node?: AgentNode) => {
      if (node?.project && node?.agent) {
        await switchAgentWorkspace(node.project, node.agent);
        return;
      }
      const picked = await pickAgent(state, 'Select an agent to switch this window\'s workspace to');
      if (picked) {
        await switchAgentWorkspace(picked.project, picked.agent);
      }
    }),

    vscode.commands.registerCommand(VIEW_AGENT_GIT_CHANGES_COMMAND, async (node?: AgentNode) => {
      let target: { project: KeeraProject; agent: KeeraAgent } | undefined;
      if (node?.project && node?.agent) {
        target = { project: node.project, agent: node.agent };
      } else {
        target = await pickAgent(state, 'Select an agent to inspect Git Changes');
      }
      if (!target) {
        return;
      }
      await agentGitChangesProvider.selectAgent(target.project, target.agent);
      await vscode.commands.executeCommand(`${AGENT_GIT_CHANGES_VIEW_ID}.focus`);
    }),

    vscode.commands.registerCommand(REFRESH_AGENT_GIT_CHANGES_COMMAND, async () => {
      await agentGitChangesProvider.refresh();
    }),

    vscode.commands.registerCommand(OPEN_ALL_AGENT_GIT_DIFFS_COMMAND, async () => {
      const target = agentGitChangesProvider.getSelectedTarget();
      if (!target) {
        vscode.window.showInformationMessage('Select an agent first to open Git Changes.');
        return;
      }
      await agentGitChangesProvider.refresh();
      const summary = agentGitChangesProvider.getCurrentSummary();
      if (!summary) {
        vscode.window.showWarningMessage(
          `Unable to inspect git changes for "${target.agent.name}".`,
        );
        return;
      }
      await openAgentGitDiffSummary(target.agent.name, summary, gitContentChanged);
    }),

    vscode.commands.registerCommand(COMMIT_AGENT_GIT_CHANGES_COMMAND, async () => {
      const target = agentGitChangesProvider.getSelectedTarget();
      if (!target) {
        vscode.window.showInformationMessage('Select an agent first to commit changes.');
        return;
      }
      let summary = agentGitChangesProvider.getCurrentSummary();
      if (!summary || !summary.ok) {
        await agentGitChangesProvider.refresh();
        summary = agentGitChangesProvider.getCurrentSummary();
      }
      if (!summary || !summary.ok) {
        vscode.window.showWarningMessage(
          summary?.error ?? `Unable to commit changes for "${target.agent.name}".`,
        );
        return;
      }

      const branchLabel = summary.branch ? ` (${summary.branch})` : '';
      const message = await vscode.window.showInputBox({
        title: `Commit Changes — ${target.agent.name}${branchLabel}`,
        prompt: 'Enter a commit message (all working tree changes will be staged and committed)',
        placeHolder: 'feat: describe your changes',
        validateInput: (value) => (value.trim() ? undefined : 'Commit message is required'),
      });
      if (message === undefined) {
        return;
      }

      const result = await commitWorktreeChanges(summary.repoRoot, message);
      if (!result.ok) {
        if (result.reason === 'nothing_to_commit') {
          vscode.window.showInformationMessage(result.error);
        } else if (result.reason === 'empty_message') {
          vscode.window.showWarningMessage(result.error);
        } else {
          vscode.window.showErrorMessage(`Failed to commit changes: ${result.error}`);
        }
        return;
      }

      await agentGitChangesProvider.refresh();
      const hashPrefix = result.shortHash ? `${result.shortHash}: ` : '';
      vscode.window.showInformationMessage(`Committed ${hashPrefix}${result.subject}`);
    }),

    vscode.commands.registerCommand(OPEN_AGENT_GIT_CHANGE_COMMAND, async (node?: GitChangeFileNode) => {
      if (!node) {
        return;
      }
      if (node.change.kind === 'untracked') {
        const absPath = path.join(node.repoRoot, node.change.path);
        await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absPath));
        return;
      }
      const descriptor = buildDiffDescriptor(node.change, node.repoRoot, node.agentName);
      await openSingleDiffDescriptor(descriptor, gitContentChanged);
    }),

    vscode.commands.registerCommand(OPEN_COMMIT_FILE_DIFF_COMMAND, async (node?: GitCommitFileNode) => {
      if (!node) {
        return;
      }
      const descriptor = buildCommitFileDiffDescriptor(node.change, node.commit, node.repoRoot);
      await openSingleDiffDescriptor(descriptor, gitContentChanged);
    }),

    vscode.commands.registerCommand('keera.openAgentFolder', async (node?: AgentNode) => {
      if (!node?.project || !node?.agent) {
        return;
      }
      await openAgentFolder(node);
    }),

    vscode.commands.registerCommand('keera.openAgentTerminal', (node?: AgentNode) => {
      if (node?.project && node?.agent) {
        terminalManager.openAgentTerminal(node.project, node.agent);
        return;
      }
      void pickAndOpenAgentTerminal(state, terminalManager);
    }),

    vscode.commands.registerCommand(REFERENCE_SELECTION_COMMAND, async () => {
      await referenceSelectionInAgent({
        getActiveEditor: () => {
          const editor = vscode.window.activeTextEditor;
          if (!editor) {
            return undefined;
          }
          const sel = editor.selection;
          return {
            uriScheme: editor.document.uri.scheme,
            fsPath: editor.document.uri.fsPath,
            isUntitled: editor.document.isUntitled,
            selection: {
              startLine: sel.start.line,
              startCharacter: sel.start.character,
              endLine: sel.end.line,
              endCharacter: sel.end.character,
            },
          };
        },
        getActiveAgentTarget: () => {
          const target = terminalManager.getTargetAgentSession();
          if (!target) {
            return undefined;
          }
          const freshProject = state.getProjectById(target.project.id) ?? target.project;
          const freshAgent =
            (state.agentsByProject.get(freshProject.id) ?? []).find(
              (a) => a.id === target.agent.id,
            ) ?? target.agent;
          return { project: freshProject, agent: freshAgent };
        },
        listAvailableAgents: () => listAgentTargets(state),
        isConnected: () => state.connected,
        pickAgent: async (candidates) => {
          const picked = await vscode.window.showQuickPick(
            candidates.map((candidate) => ({
              label: candidate.agent.name,
              description: `${candidate.project.name} · ${candidate.agent.status}`,
              target: candidate,
            })),
            { placeHolder: 'Select an agent to send the code reference to' },
          );
          return picked?.target;
        },
        openAgentTerminal: (project, agent) => {
          terminalManager.openAgentTerminal(project, agent);
        },
        sendInputToAgent: (agentId, text) => terminalManager.sendInputToAgent(agentId, text),
        getWorktrees: (projectId) => state.getWorktreesForProject(projectId),
        showWarning: (message) => {
          vscode.window.showWarningMessage(message);
        },
        showInfo: (message) => {
          vscode.window.showInformationMessage(message);
        },
      });
    }),

    vscode.commands.registerCommand(RUN_PROJECT_COMMAND_ID, async (arg?: AgentNode | vscode.Terminal) => {
      const explicitTarget: AgentTerminalTarget | undefined =
        arg instanceof AgentNode
          ? { project: arg.project, agent: arg.agent }
          : undefined;
      const terminalArg = arg instanceof AgentNode ? undefined : arg;
      const activeTerminalTarget =
        terminalManager.getAgentSessionForTerminal(terminalArg) ??
        terminalManager.getActiveAgentSession();

      await executeProjectCommandFlow({
        explicitTarget,
        activeTerminalTarget,
        openAgentIds: terminalManager.getOpenAgentIds(),
        getAvailableTargets: () => {
          const targets: AgentTerminalTarget[] = [];
          for (const project of state.projects) {
            for (const agent of state.agentsByProject.get(project.id) ?? []) {
              targets.push({ project, agent });
            }
          }
          return targets;
        },
        pickTarget: (items) =>
          vscode.window.showQuickPick(items, {
            title: 'Run Keera Project Command',
            placeHolder: 'Select an agent worktree to run a project command in',
          }),
        resolveWorktreeDirectory: (target) =>
          resolveValidAgentDirectory({
            agent: target.agent,
            project: target.project,
            getWorktrees: () => state.getWorktreesForProject(target.project.id),
          }),
        listCommands: (projectId) => client.listCommands(projectId),
        pickCommand: (items, target) =>
          vscode.window.showQuickPick(items, {
            title: `Project Commands — ${target.agent.name} (${target.project.name})`,
            placeHolder: `Select a command to run in ${target.agent.name}'s worktree shell`,
            matchOnDescription: true,
            matchOnDetail: true,
          }),
        runInWorktreeShell: (request) => {
          terminalManager.runCommandInWorktreeShell(request);
        },
        showInfo: (message) => {
          vscode.window.showInformationMessage(message);
        },
        showWarning: (message) => {
          vscode.window.showWarningMessage(message);
        },
        showError,
      });
    }),

    vscode.commands.registerCommand('keera.restartAgentCli', (node?: AgentNode) => {
      if (!node?.agent) {
        return;
      }
      const restarted = terminalManager.restartAgentCli(node.agent.id);
      if (!restarted) {
        terminalManager.openAgentTerminal(node.project, node.agent);
      }
    }),

    vscode.commands.registerCommand('keera.openEngineeringManager', () => {
      terminalManager.openEngineeringManagerTerminal();
    }),

    vscode.commands.registerCommand('keera.spawnAgent', async (node?: ProjectNode) => {
      const project = node?.project ?? state.getActiveProject() ?? state.projects[0];
      if (!project) {
        vscode.window.showWarningMessage('No Keera project available to spawn an agent.');
        return;
      }

      const name = await vscode.window.showInputBox({
        prompt: `Agent name for ${project.name}`,
        placeHolder: 'e.g. Backend Engineer',
        validateInput: (value) => (value.trim() ? undefined : 'Agent name is required'),
      });
      if (!name) {
        return;
      }

      const rolePick = await vscode.window.showQuickPick(AGENT_TYPE_OPTIONS, {
        placeHolder: 'Select agent role',
      });
      if (!rolePick) {
        return;
      }

      const providerPick = await vscode.window.showQuickPick(PROVIDER_OPTIONS, {
        placeHolder: 'Select provider',
      });
      if (!providerPick) {
        return;
      }

      const complexityPick = await vscode.window.showQuickPick(COMPLEXITY_OPTIONS, {
        placeHolder: 'Select complexity tier',
      });
      if (!complexityPick) {
        return;
      }

      const initialMessage = await vscode.window.showInputBox({
        prompt: 'Optional initial prompt to send to the agent (leave empty to open interactively)',
        placeHolder: 'Optional task instructions...',
      });

      try {
        const agent = await client.spawnAgent(project.id, {
          name: name.trim(),
          agent_type: rolePick.value,
          provider: providerPick.label,
          complexity: complexityPick.value,
          message: initialMessage?.trim() || undefined,
        });
        await state.refresh();
        terminalManager.openAgentTerminal(project, agent);
      } catch (error) {
        showError('Failed to spawn agent', error);
      }
    }),

    vscode.commands.registerCommand('keera.deleteAgent', async (node?: AgentNode) => {
      if (!node?.agent || !node?.project) {
        return;
      }
      await confirmAndDeleteAgent({
        agent: node.agent,
        project: node.project,
        confirm: async (message) => {
          const answer = await vscode.window.showWarningMessage(
            message,
            { modal: true },
            'Delete',
          );
          return answer === 'Delete';
        },
        deleteAgent: (agentId) => client.deleteAgent(agentId),
        refresh: () => state.refresh(),
        showError,
      });
    }),

    vscode.commands.registerCommand('keera.answerQuestion', async (node?: QuestionNode) => {
      const question = node?.question ?? state.pendingQuestions[0];
      if (!question) {
        vscode.window.showInformationMessage('No pending inbox items.');
        return;
      }

      let choices: string[] = [];
      let text = '';

      if (question.options.length > 0) {
        if (question.multi_select) {
          const picked = await vscode.window.showQuickPick(
            question.options.map((opt) => ({
              label: opt.label,
              description: opt.recommended ? 'Recommended' : undefined,
              detail: opt.description ?? undefined,
            })),
            {
              canPickMany: true,
              title: question.header || 'Agent Question',
              placeHolder: question.question,
            },
          );
          if (!picked || picked.length === 0) {
            return;
          }
          choices = picked.map((p) => p.label);
        } else {
          const customOption = {
            label: '$(edit) Custom response...',
            description: 'Type a custom reply',
            isCustom: true,
          };
          const picked = await vscode.window.showQuickPick(
            [
              ...question.options.map((opt) => ({
                label: opt.label,
                description: opt.recommended ? 'Recommended' : undefined,
                detail: opt.description ?? undefined,
                isCustom: false,
              })),
              customOption,
            ],
            {
              title: question.header || (question.kind === 'permission' ? 'Permission Request' : 'Agent Question'),
              placeHolder: question.question,
            },
          );
          if (!picked) {
            return;
          }
          if (picked.isCustom) {
            const input = await vscode.window.showInputBox({
              title: question.header || 'Custom Response',
              prompt: question.question,
              validateInput: (val) => (val.trim() ? undefined : 'Response cannot be empty'),
            });
            if (!input) {
              return;
            }
            text = input.trim();
          } else {
            choices = [picked.label];
          }
        }
      } else {
        const input = await vscode.window.showInputBox({
          title: question.header || 'Agent Question',
          prompt: question.question,
          validateInput: (val) => (val.trim() ? undefined : 'Response cannot be empty'),
        });
        if (!input) {
          return;
        }
        text = input.trim();
      }

      try {
        await client.answerQuestion(question.id, choices, text);
        await state.refresh();
      } catch (error) {
        showError('Failed to send answer', error);
      }
    }),

    vscode.commands.registerCommand('keera.createTask', async () => {
      const project = state.getActiveProject();
      if (!project) {
        vscode.window.showWarningMessage('Select a Keera project first.');
        return;
      }

      const title = await vscode.window.showInputBox({
        prompt: `New task title for ${project.name}`,
        placeHolder: 'e.g. Add keyboard shortcuts to terminal panel',
        validateInput: (val) => (val.trim() ? undefined : 'Title is required'),
      });
      if (!title) {
        return;
      }

      const body = await vscode.window.showInputBox({
        prompt: 'Optional task description',
        placeHolder: 'Acceptance criteria or details...',
      });

      const priority = await vscode.window.showQuickPick(['medium', 'high', 'low'], {
        placeHolder: 'Select task priority',
      });
      if (!priority) {
        return;
      }

      try {
        await client.createTask(project.id, {
          title: title.trim(),
          body: body?.trim() || undefined,
          priority,
        });
        await state.refresh();
      } catch (error) {
        showError('Failed to create task', error);
      }
    }),

    vscode.commands.registerCommand('keera.updateTaskStatus', async (node?: TaskNode) => {
      if (!node?.task) {
        return;
      }
      const nextStatus = await vscode.window.showQuickPick(TASK_STATUS_OPTIONS, {
        title: `Update status for #${node.task.id}: ${node.task.title}`,
        placeHolder: `Current: ${node.task.status}`,
      });
      if (!nextStatus || nextStatus === node.task.status) {
        return;
      }
      try {
        await client.updateTaskStatus(node.task.id, nextStatus as TaskStatus);
        await state.refresh();
      } catch (error) {
        showError('Failed to update task status', error);
      }
    }),

    vscode.commands.registerCommand('keera.deleteTask', async (node?: TaskNode) => {
      if (!node?.task) {
        return;
      }
      const confirm = await vscode.window.showWarningMessage(
        `Delete task #${node.task.id} "${node.task.title}"?`,
        { modal: true },
        'Delete',
      );
      if (confirm !== 'Delete') {
        return;
      }
      try {
        await client.deleteTask(node.task.id);
        await state.refresh();
      } catch (error) {
        showError('Failed to delete task', error);
      }
    }),

    vscode.commands.registerCommand('keera.openWorktree', async (node?: WorktreeNode) => {
      if (!node?.worktree) {
        return;
      }
      const resolved = path.resolve(node.worktree.path);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        vscode.window.showErrorMessage('Worktree directory does not exist on disk.');
        return;
      }
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(resolved), true);
    }),

    vscode.commands.registerCommand(DELETE_WORKTREE_COMMAND, async (node?: WorktreeNode) => {
      let target = node?.worktree;
      if (!target) {
        const removable = state.worktrees.filter((wt) => !wt.is_main);
        if (removable.length === 0) {
          vscode.window.showInformationMessage('No removable worktrees available for the active project.');
          return;
        }
        const picked = await vscode.window.showQuickPick(
          removable.map((worktree) => ({
            label: formatWorktreeDisplayName(worktree),
            description: worktree.branch ?? (worktree.detached ? 'detached' : ''),
            detail: worktree.path,
            worktree,
          })),
          { placeHolder: 'Select a worktree to delete' },
        );
        target = picked?.worktree;
      }
      if (!target) {
        return;
      }

      const activeProject = state.getActiveProject();
      const mainRepoRoot = resolveMainRepoRoot(state.worktrees, activeProject?.path);

      await confirmAndDeleteWorktree({
        worktree: target,
        mainRepoRoot,
        confirm: async (message, confirmLabel) => {
          const answer = await vscode.window.showWarningMessage(
            message,
            { modal: true },
            confirmLabel,
          );
          return answer === confirmLabel;
        },
        refresh: async () => {
          state.removeWorktreeFromCache(activeProject?.id ?? null, target.path);
          await state.refresh();
        },
        showInfo: (message) => {
          vscode.window.showInformationMessage(message);
        },
        showWarning: (message) => {
          vscode.window.showWarningMessage(message);
        },
        showError: (message) => {
          vscode.window.showErrorMessage(message);
        },
      });
    }),

    vscode.commands.registerCommand('keera.openInBrowser', async () => {
      try {
        const parsed = validateServerUrl(client.getServerUrl());
        await vscode.env.openExternal(vscode.Uri.parse(parsed.toString()));
      } catch (error) {
        showError('Invalid Keera server URL', error);
      }
    }),

    vscode.commands.registerCommand('keera.configureServer', async () => {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'keera.serverUrl');
    }),

    vscode.commands.registerCommand(OPEN_SETTINGS_COMMAND, () => {
      settingsPanel.open(context);
    }),
  ];

  context.subscriptions.push(
    state,
    settingsPanel,
    terminalManager,
    engineeringManagerProvider,
    agentsProvider,
    agentGitChangesProvider,
    inboxProvider,
    tasksProvider,
    worktreesProvider,
    engineeringManagerView,
    agentsView,
    agentGitChangesView,
    gitDecorationProviderSub,
    inboxView,
    tasksView,
    worktreesView,
    statusBar,
    stateSub,
    gitChangesStateSub,
    activeTerminalSub,
    terminalSessionsSub,
    configSub,
    gitContentChanged,
    gitContentProviderSub,
    ...commands,
    new vscode.Disposable(() => sidebarSocket.dispose()),
  );

  warnIfInsecureRemoteUrl(config.serverUrl);
  updateChrome();
  updateAgentTerminalContext();
  sidebarSocket.start();
  void state.refresh();
}

export function deactivate(): void {
  // All resources are cleaned up via context.subscriptions
}

function safeReadConfig() {
  try {
    return getKeeraConfig();
  } catch (error) {
    showError('Invalid Keera configuration, falling back to default', error);
    return { serverUrl: 'http://127.0.0.1:4545' };
  }
}

function warnIfInsecureRemoteUrl(serverUrl: string): void {
  try {
    const parsed = validateServerUrl(serverUrl);
    if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
      vscode.window.showWarningMessage(
        'Keera server URL uses plain HTTP for a non-local host. Consider using HTTPS.',
      );
    }
  } catch {
    // Handled elsewhere
  }
}

function listAgentTargets(state: KeeraState): AgentTarget[] {
  const activeProjectId = state.activeProjectId;
  const orderedProjects = [...state.projects].sort((a, b) => {
    if (a.id === activeProjectId && b.id !== activeProjectId) {
      return -1;
    }
    if (b.id === activeProjectId && a.id !== activeProjectId) {
      return 1;
    }
    return 0;
  });

  const targets: AgentTarget[] = [];
  for (const project of orderedProjects) {
    for (const agent of state.agentsByProject.get(project.id) ?? []) {
      targets.push({ project, agent });
    }
  }
  return targets;
}

async function pickAgent(
  state: KeeraState,
  placeHolder: string,
): Promise<{ project: KeeraProject; agent: KeeraAgent } | undefined> {
  const items: Array<{ label: string; description: string; projectId: number; agentId: number }> = [];
  for (const project of state.projects) {
    for (const agent of state.agentsByProject.get(project.id) ?? []) {
      items.push({
        label: agent.name,
        description: `${project.name} · ${agent.status}`,
        projectId: project.id,
        agentId: agent.id,
      });
    }
  }
  if (items.length === 0) {
    vscode.window.showInformationMessage('No Keera agents found.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(items, { placeHolder });
  if (!picked) {
    return undefined;
  }
  const project = state.getProjectById(picked.projectId);
  const agent = (state.agentsByProject.get(picked.projectId) ?? []).find(
    (a) => a.id === picked.agentId,
  );
  if (!project || !agent) {
    return undefined;
  }
  return { project, agent };
}

async function pickAndOpenAgentTerminal(
  state: KeeraState,
  terminalManager: KeeraTerminalManager,
): Promise<void> {
  const picked = await pickAgent(state, 'Select an agent to open its terminal');
  if (picked) {
    terminalManager.openAgentTerminal(picked.project, picked.agent);
  }
}

function diffSideToUri(side: DiffSideSpec): vscode.Uri {
  if (side.type === 'file') {
    return vscode.Uri.file(side.absPath);
  }
  const normalizedPath = side.filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return vscode.Uri.from({
    scheme: KEERA_GIT_SCHEME,
    path: `/${normalizedPath}`,
    query: buildGitContentUriQuery({
      repoRoot: side.repoRoot,
      ref: side.ref,
      filePath: side.filePath,
      empty: side.empty,
    }),
  });
}

interface GitChangeQuickPickItem extends vscode.QuickPickItem {
  change?: GitFileChange;
}

function toGitChangeQuickPickItem(change: GitFileChange): GitChangeQuickPickItem {
  const fileName = path.basename(change.path);
  const dirName = path.dirname(change.path);
  const statusLabel = formatGitChangeStatusLabel(change);
  const description = dirName && dirName !== '.' ? `${dirName} · ${statusLabel}` : statusLabel;
  return {
    label: `$(${iconForGitChangeKind(change.kind)}) ${fileName}`,
    description,
    change,
  };
}

function notifyGitContentIfVirtual(
  uri: vscode.Uri,
  gitContentChanged: vscode.EventEmitter<vscode.Uri>,
): void {
  if (uri.scheme === KEERA_GIT_SCHEME) {
    gitContentChanged.fire(uri);
  }
}

async function openSingleDiffDescriptor(
  entry: DiffEntryDescriptor,
  gitContentChanged: vscode.EventEmitter<vscode.Uri>,
): Promise<void> {
  const leftUri = diffSideToUri(entry.left);
  const rightUri = diffSideToUri(entry.right);
  notifyGitContentIfVirtual(leftUri, gitContentChanged);
  notifyGitContentIfVirtual(rightUri, gitContentChanged);
  await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, entry.title);
}

async function openAgentGitDiffSummary(
  agentName: string,
  summary: GitChangesSummary,
  gitContentChanged: vscode.EventEmitter<vscode.Uri>,
): Promise<void> {
  await presentAgentGitChanges({
    agentName,
    summary,
    openMultiDiff: async (title, entries) => {
      const resourceList: Array<[vscode.Uri, vscode.Uri, vscode.Uri]> = entries.map((entry) => {
        const labelUri = vscode.Uri.file(entry.labelAbsPath);
        const originalUri = diffSideToUri(entry.left);
        const modifiedUri = diffSideToUri(entry.right);
        notifyGitContentIfVirtual(originalUri, gitContentChanged);
        notifyGitContentIfVirtual(modifiedUri, gitContentChanged);
        return [labelUri, originalUri, modifiedUri];
      });
      await vscode.commands.executeCommand('vscode.changes', title, resourceList);
    },
    openSingleDiff: async (entry) => {
      await openSingleDiffDescriptor(entry, gitContentChanged);
    },
    pickChange: async (changes, title, placeHolder) => {
      const picked = await vscode.window.showQuickPick(
        changes.map(toGitChangeQuickPickItem),
        {
          title,
          placeHolder,
          matchOnDescription: true,
        },
      );
      return picked?.change;
    },
    showInfo: (message) => {
      vscode.window.showInformationMessage(message);
    },
    showWarning: (message) => {
      vscode.window.showWarningMessage(message);
    },
  });
}

function showError(prefix: string, error: unknown): void {
  const message = error instanceof Error ? error.message : 'Unexpected error';
  vscode.window.showErrorMessage(`${prefix}: ${message}`);
}
