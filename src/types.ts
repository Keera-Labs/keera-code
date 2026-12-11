export type AgentStatus = 'idle' | 'running' | 'waiting' | 'needs_input';
export type AttentionKind = 'question' | 'permission';

export type AgentType =
  | 'pm'
  | 'software_engineer'
  | 'software_engineer_frontend'
  | 'reviewer'
  | 'qa';

export type TaskComplexity = 'easy' | 'medium' | 'hard';
export type CommandKind = 'run' | 'setup';

export type TaskStatus =
  | 'pending'
  | 'created'
  | 'assigned'
  | 'acked'
  | 'in_progress'
  | 'blocked'
  | 'in_review'
  | 'approved'
  | 'changes_requested'
  | 'merged'
  | 'done'
  | 'completed'
  | 'cancelled';

export interface KeeraProject {
  id: number;
  name: string;
  slug: string;
  path: string;
  language: string | null;
  workspace_id: number | null;
  claude_status: string | null;
  hidden?: boolean;
}

export interface AgentFlags {
  dangerously_skip_permissions?: boolean;
  plan_mode?: boolean;
  verbose?: boolean;
  max_turns?: number | null;
}

export interface KeeraAgent {
  id: number;
  project_id: number;
  name: string;
  slug: string;
  description: string | null;
  provider: string;
  model: string;
  system_prompt: string | null;
  agent_type: string;
  status: AgentStatus;
  attention_kind: AttentionKind | null;
  attention_prompt: string | null;
  flags: AgentFlags;
  dangerously_skip_permissions: boolean;
  plan_mode: boolean;
  task_id: number | null;
  orchestrator_id: number | null;
  use_worktree?: boolean;
  worktree_branch?: string | null;
  working_directory?: string | null;
  created_at: string | null;
}

export interface AgentQuestionOption {
  label: string;
  description: string | null;
  recommended: boolean;
}

export interface KeeraQuestion {
  id: number;
  agent_id: number;
  project_id: number | null;
  tool_use_id: string | null;
  kind: AttentionKind;
  question: string;
  header: string | null;
  detail: string | null;
  options: AgentQuestionOption[];
  multi_select: boolean;
  status: 'pending' | 'answered';
  answer: string | null;
  answered_at: string | null;
  created_at: string | null;
  agent_name?: string;
  agent_type?: string;
  agent_model?: string | null;
  task_id?: number | null;
  worktree?: string | null;
  project_name?: string | null;
  project_slug?: string | null;
}

export interface KeeraTask {
  id: number;
  project_id: number;
  title: string;
  body: string | null;
  status: TaskStatus;
  priority: string | null;
  complexity: TaskComplexity | null;
  assignees: string[];
  pr_number?: number | null;
  pr_url?: string | null;
  branch?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface KeeraWorktree {
  path: string;
  branch: string | null;
  head: string | null;
  detached: boolean;
  is_main: boolean;
  is_current: boolean;
  locked: boolean;
  prunable: boolean;
  agent_id: number | null;
  agent_name: string | null;
}

export interface KeeraCommandRun {
  id: string;
  command_id: number | null;
  label: string;
  command: string;
  worktree: string | null;
  status: string;
  exit_code: number | null;
  started_at: string | null;
  ended_at: string | null;
  duration_ms: number | null;
  timeout_seconds: number | null;
}

export interface KeeraCommand {
  id: number;
  project_id: number;
  label: string;
  command: string;
  description: string;
  category: string;
  shortcut: string;
  kind: CommandKind;
  run: KeeraCommandRun | null;
}

export interface JsonApiResource {
  type?: string;
  id: string | number;
  attributes?: Record<string, unknown>;
}

export interface SpawnAgentPayload {
  name: string;
  agent_type: AgentType;
  provider: string;
  complexity: TaskComplexity;
  message?: string;
  dangerously_skip_permissions?: boolean;
}

export interface CreateTaskPayload {
  title: string;
  body?: string;
  priority?: string;
  complexity?: TaskComplexity;
  assignees?: string[];
}

export function normalizeAgent(resource: JsonApiResource): KeeraAgent {
  const attr = resource.attributes ?? {};
  let flags: AgentFlags = {};
  if (typeof attr.flags === 'string') {
    try {
      flags = (JSON.parse(attr.flags) as AgentFlags) ?? {};
    } catch {
      flags = {};
    }
  } else if (attr.flags && typeof attr.flags === 'object') {
    flags = attr.flags as AgentFlags;
  }

  return {
    id: Number(resource.id ?? attr.id),
    project_id: Number(attr.project_id),
    name: String(attr.name ?? ''),
    slug: String(attr.slug ?? ''),
    description: typeof attr.description === 'string' ? attr.description : null,
    provider: typeof attr.provider === 'string' && attr.provider ? attr.provider : 'claude',
    model: String(attr.model ?? ''),
    system_prompt: typeof attr.system_prompt === 'string' ? attr.system_prompt : null,
    agent_type: String(attr.agent_type ?? 'software_engineer'),
    status: (attr.status as AgentStatus) ?? 'idle',
    attention_kind: (attr.attention_kind as AttentionKind | null) ?? null,
    attention_prompt: typeof attr.attention_prompt === 'string' ? attr.attention_prompt : null,
    flags,
    dangerously_skip_permissions: Boolean(attr.dangerously_skip_permissions),
    plan_mode: Boolean(attr.plan_mode),
    task_id: attr.task_id == null ? null : Number(attr.task_id),
    orchestrator_id: attr.orchestrator_id == null ? null : Number(attr.orchestrator_id),
    use_worktree: Boolean(attr.use_worktree),
    worktree_branch:
      typeof attr.worktree_branch === 'string' && attr.worktree_branch
        ? attr.worktree_branch
        : null,
    working_directory:
      typeof attr.working_directory === 'string' && attr.working_directory
        ? attr.working_directory
        : null,
    created_at: typeof attr.created_at === 'string' ? attr.created_at : null,
  };
}

export function normalizeQuestion(resource: JsonApiResource): KeeraQuestion {
  const attr = resource.attributes ?? {};
  const rawOptions = Array.isArray(attr.options) ? attr.options : [];
  const options: AgentQuestionOption[] = rawOptions
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((opt) => ({
      label: String(opt.label ?? ''),
      description: typeof opt.description === 'string' ? opt.description : null,
      recommended: Boolean(opt.recommended),
    }));

  return {
    id: Number(resource.id),
    agent_id: Number(attr.agent_id),
    project_id: attr.project_id == null ? null : Number(attr.project_id),
    tool_use_id: typeof attr.tool_use_id === 'string' ? attr.tool_use_id : null,
    kind: attr.kind === 'permission' ? 'permission' : 'question',
    question: String(attr.question ?? ''),
    header: typeof attr.header === 'string' ? attr.header : null,
    detail: typeof attr.detail === 'string' ? attr.detail : null,
    options,
    multi_select: Boolean(attr.multi_select),
    status: attr.status === 'answered' ? 'answered' : 'pending',
    answer: typeof attr.answer === 'string' ? attr.answer : null,
    answered_at: typeof attr.answered_at === 'string' ? attr.answered_at : null,
    created_at: typeof attr.created_at === 'string' ? attr.created_at : null,
    agent_name: typeof attr.agent_name === 'string' ? attr.agent_name : undefined,
    agent_type: typeof attr.agent_type === 'string' ? attr.agent_type : undefined,
    agent_model: typeof attr.agent_model === 'string' ? attr.agent_model : null,
    task_id: attr.task_id == null ? null : Number(attr.task_id),
    worktree: typeof attr.worktree === 'string' ? attr.worktree : null,
    project_name: typeof attr.project_name === 'string' ? attr.project_name : null,
    project_slug: typeof attr.project_slug === 'string' ? attr.project_slug : null,
  };
}

export function normalizeTask(resource: JsonApiResource): KeeraTask {
  const attr = resource.attributes ?? {};
  const assignees = Array.isArray(attr.assignees)
    ? attr.assignees.map((entry) => String(entry))
    : [];

  return {
    id: Number(resource.id),
    project_id: Number(attr.project_id),
    title: String(attr.title ?? ''),
    body: typeof attr.body === 'string' ? attr.body : null,
    status: (attr.status as TaskStatus) ?? 'pending',
    priority: typeof attr.priority === 'string' ? attr.priority : null,
    complexity: (attr.complexity as TaskComplexity | null) ?? null,
    assignees,
    pr_number: attr.pr_number == null ? null : Number(attr.pr_number),
    pr_url: typeof attr.pr_url === 'string' ? attr.pr_url : null,
    branch: typeof attr.branch === 'string' ? attr.branch : null,
    created_at: typeof attr.created_at === 'string' ? attr.created_at : null,
    updated_at: typeof attr.updated_at === 'string' ? attr.updated_at : null,
  };
}

function normalizeCommandRun(raw: unknown): KeeraCommandRun | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const record = raw as Record<string, unknown>;
  return {
    id: String(record.id ?? ''),
    command_id: record.command_id == null ? null : Number(record.command_id),
    label: String(record.label ?? ''),
    command: String(record.command ?? ''),
    worktree: typeof record.worktree === 'string' ? record.worktree : null,
    status: String(record.status ?? ''),
    exit_code: record.exit_code == null ? null : Number(record.exit_code),
    started_at: typeof record.started_at === 'string' ? record.started_at : null,
    ended_at: typeof record.ended_at === 'string' ? record.ended_at : null,
    duration_ms: record.duration_ms == null ? null : Number(record.duration_ms),
    timeout_seconds: record.timeout_seconds == null ? null : Number(record.timeout_seconds),
  };
}

export function normalizeCommand(resource: JsonApiResource): KeeraCommand {
  const attr = resource.attributes ?? {};
  return {
    id: Number(resource.id),
    project_id: Number(attr.project_id),
    label: String(attr.label ?? ''),
    command: String(attr.command ?? ''),
    description: typeof attr.description === 'string' ? attr.description : '',
    category: typeof attr.category === 'string' && attr.category ? attr.category : 'General',
    shortcut: typeof attr.shortcut === 'string' ? attr.shortcut : '',
    kind: attr.kind === 'setup' ? 'setup' : 'run',
    run: normalizeCommandRun(attr.run),
  };
}
