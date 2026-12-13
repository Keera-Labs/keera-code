import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { KeeraClient } from './keeraClient';
import {
  filterSidebarProjects,
  isProjectHidden,
  mergeProjectVisibility,
} from './projectFilter';
import { planSidebarRefresh } from './sidebarRefreshPlan';
import { SidebarChange } from './sidebarSocket';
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

  private refreshRun: Promise<void> | null = null;
  private refreshRequestedDuringRun = false;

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

  public removeWorktreeFromCache(projectId: number | null, worktreePath: string): void {
    const targetPath = normalizeFsPath(worktreePath);
    const keep = (worktree: KeeraWorktree) => normalizeFsPath(worktree.path) !== targetPath;
    if (projectId !== null) {
      const cached = this.worktreesByProject.get(projectId);
      if (cached) {
        this.worktreesByProject.set(projectId, cached.filter(keep));
      }
    }
    this.worktrees = this.worktrees.filter(keep);
    this.didChangeEmitter.fire();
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

  public refresh(): Promise<void> {
    if (this.refreshRun) {
      this.refreshRequestedDuringRun = true;
      return this.refreshRun;
    }
    this.refreshRun = this.runRefreshes().finally(() => {
      this.refreshRun = null;
    });
    return this.refreshRun;
  }

  public async applySidebarChanges(changes: readonly SidebarChange[]): Promise<void> {
    const plan = planSidebarRefresh(changes, this.activeProjectId);
    if (plan.full || this.refreshRun || !this.connected) {
      await this.refresh();
      return;
    }

    const activeProjectId = this.activeProjectId;
    const agentProjectIds =
      plan.agentProjectIds === 'all'
        ? this.projects.map((project) => project.id)
        : plan.agentProjectIds.filter((projectId) => this.getProjectById(projectId));
    const tasks = plan.tasks && activeProjectId !== null;
    const worktrees = plan.worktrees && activeProjectId !== null;
    if (!plan.inbox && agentProjectIds.length === 0 && !tasks && !worktrees) {
      return;
    }

    await Promise.allSettled([
      plan.inbox ? this.loadPendingQuestions() : undefined,
      agentProjectIds.length > 0 ? this.loadAgents(agentProjectIds) : undefined,
      tasks ? this.loadTasks(activeProjectId) : undefined,
      worktrees ? this.loadWorktrees(activeProjectId) : undefined,
    ]);
    this.didChangeEmitter.fire();
  }

  public markLiveUpdatesDisconnected(reason: string): void {
    if (!this.connected && this.lastError === reason) {
      return;
    }
    this.connected = false;
    this.lastError = reason;
    this.didChangeEmitter.fire();
  }

  private async runRefreshes(): Promise<void> {
    do {
      this.refreshRequestedDuringRun = false;
      await this.loadAll();
    } while (this.refreshRequestedDuringRun);
  }

  private async loadAll(): Promise<void> {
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

      this.agentsByProject = await this.fetchAgents(projects.map((project) => project.id));

      await this.refreshActiveProjectDetails();
    } catch (error) {
      this.connected = false;
      this.lastError = error instanceof Error ? error.message : 'Unable to connect to Keera';
    } finally {
      this.didChangeEmitter.fire();
    }
  }

  private async loadPendingQuestions(): Promise<void> {
    this.pendingQuestions = await this.client.listPendingQuestions();
  }

  private async loadAgents(projectIds: readonly number[]): Promise<void> {
    for (const [projectId, agents] of await this.fetchAgents(projectIds)) {
      this.agentsByProject.set(projectId, agents);
    }
  }

  private async fetchAgents(projectIds: readonly number[]): Promise<Map<number, KeeraAgent[]>> {
    const results = await Promise.allSettled(
      projectIds.map(async (projectId) => ({
        projectId,
        agents: await this.client.listAgents(projectId),
      })),
    );
    const agentsByProject = new Map<number, KeeraAgent[]>();
    for (const result of results) {
      if (result.status === 'fulfilled') {
        agentsByProject.set(result.value.projectId, result.value.agents);
      }
    }
    return agentsByProject;
  }

  private async loadTasks(projectId: number): Promise<void> {
    const tasks = await this.client.listTasks(projectId);
    if (this.activeProjectId === projectId) {
      this.tasks = tasks;
    }
  }

  private async loadWorktrees(projectId: number): Promise<void> {
    const worktrees = await this.client.listWorktrees(projectId);
    this.worktreesByProject.set(projectId, worktrees);
    if (this.activeProjectId === projectId) {
      this.worktrees = worktrees;
    }
  }

  private async refreshActiveProjectDetails(): Promise<void> {
    if (this.activeProjectId === null || !this.connected) {
      this.tasks = [];
      this.worktrees = [];
      return;
    }

    const projectId = this.activeProjectId;
    const [tasksResult, worktreesResult] = await Promise.allSettled([
      this.loadTasks(projectId),
      this.loadWorktrees(projectId),
    ]);
    if (this.activeProjectId !== projectId) {
      return;
    }
    if (tasksResult.status === 'rejected') {
      this.tasks = [];
    }
    if (worktreesResult.status === 'rejected') {
      this.worktrees = [];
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
