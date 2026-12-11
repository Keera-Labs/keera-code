import {
  CreateTaskPayload,
  JsonApiResource,
  KeeraAgent,
  KeeraCommand,
  KeeraProject,
  KeeraQuestion,
  KeeraTask,
  KeeraWorktree,
  SpawnAgentPayload,
  TaskStatus,
  normalizeAgent,
  normalizeCommand,
  normalizeQuestion,
  normalizeTask,
} from './types';
import { validateServerUrl } from './urlUtils';

const REQUEST_TIMEOUT_MS = 10000;
const PROJECTS_PAGE_SIZE = 10;
const MAX_PROJECT_PAGES = 20;

export class KeeraApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'KeeraApiError';
  }
}

export class KeeraClient {
  private baseUrl: string;

  constructor(serverUrl: string) {
    this.baseUrl = validateServerUrl(serverUrl).toString().replace(/\/+$/, '');
  }

  public setServerUrl(serverUrl: string): void {
    this.baseUrl = validateServerUrl(serverUrl).toString().replace(/\/+$/, '');
  }

  public getServerUrl(): string {
    return this.baseUrl;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    let serializedBody: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: serializedBody,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Network error';
      throw new KeeraApiError(`Unable to reach Keera server (${reason})`, 0);
    }

    if (!response.ok) {
      let detail = response.statusText || `HTTP ${response.status}`;
      try {
        const payload = (await response.json()) as Record<string, unknown>;
        if (typeof payload.error === 'string' && payload.error) {
          detail = payload.error;
        } else if (typeof payload.detail === 'string' && payload.detail) {
          detail = payload.detail;
        }
      } catch {
        // Ignore non-JSON error bodies
      }
      throw new KeeraApiError(detail, response.status);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }

  public async listProjects(options: { includeHidden?: boolean } = {}): Promise<KeeraProject[]> {
    const includeHidden = options.includeHidden ?? false;
    const includeHiddenParam = includeHidden ? 'include_hidden=1&' : '';
    const all: KeeraProject[] = [];
    const seenIds = new Set<number>();

    for (let page = 1; page <= MAX_PROJECT_PAGES; page += 1) {
      const batch = await this.request<KeeraProject[]>(
        'GET',
        `/api/projects?${includeHiddenParam}per_page=${PROJECTS_PAGE_SIZE}&page=${page}`,
      );
      if (!Array.isArray(batch) || batch.length === 0) {
        break;
      }
      for (const project of batch) {
        if (!seenIds.has(project.id)) {
          seenIds.add(project.id);
          all.push(project);
        }
      }
      if (batch.length < PROJECTS_PAGE_SIZE) {
        break;
      }
    }

    return all;
  }

  public async setProjectVisibility(projectId: number, hidden: boolean): Promise<void> {
    await this.request<unknown>(
      'PATCH',
      `/api/projects/${encodeURIComponent(String(projectId))}/visibility`,
      { hidden },
    );
  }

  public async listAgents(projectId: number): Promise<KeeraAgent[]> {
    const doc = await this.request<{ data?: JsonApiResource[] }>(
      'GET',
      `/api/projects/${encodeURIComponent(String(projectId))}/agents`,
    );
    return (doc.data ?? []).map(normalizeAgent);
  }

  public async spawnAgent(projectId: number, payload: SpawnAgentPayload): Promise<KeeraAgent> {
    const doc = await this.request<{ data: JsonApiResource }>(
      'POST',
      `/api/projects/${encodeURIComponent(String(projectId))}/agents/spawn`,
      payload,
    );
    return normalizeAgent(doc.data);
  }

  public async deleteAgent(agentId: number): Promise<void> {
    await this.request<unknown>('DELETE', `/api/agents/${encodeURIComponent(String(agentId))}`);
  }

  public async listPendingQuestions(): Promise<KeeraQuestion[]> {
    const doc = await this.request<{ data?: JsonApiResource[] }>(
      'GET',
      '/api/agent-questions?status=pending',
    );
    return (doc.data ?? []).map(normalizeQuestion);
  }

  public async answerQuestion(
    questionId: number,
    choices: string[],
    text: string,
  ): Promise<KeeraQuestion> {
    const doc = await this.request<{ data: JsonApiResource }>(
      'POST',
      `/api/agent-questions/${encodeURIComponent(String(questionId))}/answer`,
      { choices, text },
    );
    return normalizeQuestion(doc.data);
  }

  public async listTasks(projectId: number): Promise<KeeraTask[]> {
    const doc = await this.request<{ data?: JsonApiResource[] }>(
      'GET',
      `/api/projects/${encodeURIComponent(String(projectId))}/tasks`,
    );
    return (doc.data ?? []).map(normalizeTask);
  }

  public async createTask(projectId: number, payload: CreateTaskPayload): Promise<KeeraTask> {
    const doc = await this.request<{ data: JsonApiResource }>(
      'POST',
      `/api/projects/${encodeURIComponent(String(projectId))}/tasks`,
      payload,
    );
    return normalizeTask(doc.data);
  }

  public async updateTaskStatus(taskId: number, status: TaskStatus): Promise<KeeraTask> {
    const doc = await this.request<{ data: JsonApiResource }>(
      'PATCH',
      `/api/tasks/${encodeURIComponent(String(taskId))}`,
      { status },
    );
    return normalizeTask(doc.data);
  }

  public async deleteTask(taskId: number): Promise<void> {
    await this.request<void>('DELETE', `/api/tasks/${encodeURIComponent(String(taskId))}`);
  }

  public async listWorktrees(projectId: number): Promise<KeeraWorktree[]> {
    const doc = await this.request<{ worktrees?: KeeraWorktree[] }>(
      'GET',
      `/api/projects/${encodeURIComponent(String(projectId))}/git/worktrees`,
    );
    return doc.worktrees ?? [];
  }

  public async listCommands(projectId: number, worktree?: string | null): Promise<KeeraCommand[]> {
    const query =
      worktree && worktree.trim()
        ? `?worktree=${encodeURIComponent(worktree.trim())}`
        : '';
    const doc = await this.request<{ data?: JsonApiResource[] }>(
      'GET',
      `/api/projects/${encodeURIComponent(String(projectId))}/commands${query}`,
    );
    return (doc.data ?? []).map(normalizeCommand);
  }
}
