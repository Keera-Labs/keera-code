import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { KeeraClient } from './keeraClient';
import {
  filterSidebarProjects,
  isProjectHidden,
  mergeProjectVisibility,
} from './projectFilter';
import {
  KeeraAgent,
  KeeraProject,
  KeeraQuestion,
  KeeraTask,
  KeeraWorktree,
} from './types';

function expandHome(rawPath: string): string {
  if (rawPath === '~') {
    return os.homedir();
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function normalizeFsPath(rawPath: string): string {
  return path.resolve(expandHome(rawPath));
}

export class KeeraState implements vscode.Disposable {
  private readonly didChangeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChange: vscode.Event<void> = this.didChangeEmitter.event;

  public connected = false;
  public lastError: string | null = null;
  public projects: KeeraProject[] = [];
  public agentsByProject = new Map<number, KeeraAgent[]>();
  public pendingQuestions: KeeraQuestion[] = [];
  public tasks: KeeraTask[] = [];
  public worktrees: KeeraWorktree[] = [];
  public worktreesByProject = new Map<number, KeeraWorktree[]>();
  public activeProjectId: number | null = null;
  public projectSearchQuery = '';

  private refreshing = false;

  constructor(private readonly client: KeeraClient) {}

  public getActiveProject(): KeeraProject | undefined {
    if (this.activeProjectId === null) {
      return undefined;
    }
    return this.projects.find((p) => p.id === this.activeProjectId);
  }

  public getProjectById(projectId: number): KeeraProject | undefined {
    return this.projects.find((p) => p.id === projectId);
  }

  public getVisibleProjects(): KeeraProject[] {
    return filterSidebarProjects(this.projects, '');
  }

  public getHiddenProjects(): KeeraProject[] {
    return this.projects.filter((project) => isProjectHidden(project));
  }

  public getFilteredSidebarProjects(): KeeraProject[] {
    return filterSidebarProjects(this.projects, this.projectSearchQuery);
  }

  public setProjectSearchQuery(query: string): void {
    this.projectSearchQuery = query.trim();
    this.didChangeEmitter.fire();
  }

  public clearProjectSearch(): void {
    this.setProjectSearchQuery('');
  }

  public async setProjectHidden(projectId: number, hidden: boolean): Promise<void> {
    await this.client.setProjectVisibility(projectId, hidden);
    if (hidden && this.activeProjectId === projectId) {
      this.activeProjectId = null;
    }
    await this.refresh();
  }

  public async getWorktreesForProject(projectId: number): Promise<KeeraWorktree[]> {
    try {
      const worktrees = await this.client.listWorktrees(projectId);
      this.worktreesByProject.set(projectId, worktrees);
      if (this.activeProjectId === projectId) {
        this.worktrees = worktrees;
      }
      return worktrees;
    } catch {
      return this.worktreesByProject.get(projectId) ?? [];
    }
  }

  public async setActiveProject(projectId: number | null): Promise<void> {
    this.activeProjectId = projectId;
    await this.refreshActiveProjectDetails();
    this.didChangeEmitter.fire();
  }

  public getRunningAgentCount(): number {
    let count = 0;
    for (const agents of this.agentsByProject.values()) {
      for (const agent of agents) {
        if (agent.status === 'running') {
          count += 1;
        }
      }
    }
    return count;
  }

  public async refresh(): Promise<void> {
    if (this.refreshing) {
      return;
    }
    this.refreshing = true;
    try {
      const [visibleProjects, allProjects, pendingQuestions] = await Promise.all([
        this.client.listProjects({ includeHidden: false }),
        this.client.listProjects({ includeHidden: true }),
        this.client.listPendingQuestions(),
      ]);

      const projects = mergeProjectVisibility(visibleProjects, allProjects);

      this.connected = true;
      this.lastError = null;
      this.projects = projects;
      this.pendingQuestions = pendingQuestions;

      this.ensureActiveProjectSelection();

      const agentResults = await Promise.allSettled(
        projects.map(async (project) => ({
          projectId: project.id,
          agents: await this.client.listAgents(project.id),
        })),
      );

      const nextAgents = new Map<number, KeeraAgent[]>();
      for (const result of agentResults) {
        if (result.status === 'fulfilled') {
          nextAgents.set(result.value.projectId, result.value.agents);
        }
      }
      this.agentsByProject = nextAgents;

      await this.refreshActiveProjectDetails();
    } catch (error) {
      this.connected = false;
      this.lastError = error instanceof Error ? error.message : 'Unable to connect to Keera';
    } finally {
      this.refreshing = false;
      this.didChangeEmitter.fire();
    }
  }

  private async refreshActiveProjectDetails(): Promise<void> {
    if (this.activeProjectId === null || !this.connected) {
      this.tasks = [];
      this.worktrees = [];
      return;
    }

    const [tasksResult, worktreesResult] = await Promise.allSettled([
      this.client.listTasks(this.activeProjectId),
      this.client.listWorktrees(this.activeProjectId),
    ]);

    this.tasks = tasksResult.status === 'fulfilled' ? tasksResult.value : [];
    this.worktrees = worktreesResult.status === 'fulfilled' ? worktreesResult.value : [];
    if (worktreesResult.status === 'fulfilled') {
      this.worktreesByProject.set(this.activeProjectId, worktreesResult.value);
    }
  }

  private ensureActiveProjectSelection(): void {
    if (
      this.activeProjectId !== null &&
      this.projects.some((project) => project.id === this.activeProjectId)
    ) {
      return;
    }

    const visibleProjects = this.getVisibleProjects();
    const candidates = visibleProjects.length > 0 ? visibleProjects : this.projects;

    const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
    for (const folder of workspaceFolders) {
      const folderPath = normalizeFsPath(folder.uri.fsPath);
      const match =
        candidates.find((project) => {
          const projectPath = normalizeFsPath(project.path);
          return (
            folderPath === projectPath ||
            folderPath.startsWith(projectPath + path.sep)
          );
        }) ??
        this.projects.find((project) => {
          const projectPath = normalizeFsPath(project.path);
          return (
            folderPath === projectPath ||
            folderPath.startsWith(projectPath + path.sep)
          );
        });
      if (match) {
        this.activeProjectId = match.id;
        return;
      }
    }

    this.activeProjectId = candidates[0]?.id ?? null;
  }

  public dispose(): void {
    this.didChangeEmitter.dispose();
  }
}
