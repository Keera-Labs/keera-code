import { expandAndResolvePath, ValidAgentDirectoryResult } from './agentFolder';
import { KeeraAgent, KeeraCommand, KeeraProject } from './types';

export const RUN_PROJECT_COMMAND_ID = 'keera.runProjectCommand';
export const AGENT_TERMINAL_ACTIVE_CONTEXT = 'keera.agentTerminalActive';

export interface AgentTerminalTarget {
  project: KeeraProject;
  agent: KeeraAgent;
}

export interface ProjectCommandPickItem {
  label: string;
  description?: string;
  detail: string;
  command: KeeraCommand;
}

export interface AgentTargetPickItem {
  label: string;
  description: string;
  target: AgentTerminalTarget;
}

export interface WorktreeShellExecutionRequest {
  target: AgentTerminalTarget;
  command: KeeraCommand;
  cwd: string;
  shellCommand: string;
}

export interface WorktreeShellTerminalDescriptor {
  name: string;
  cwd: string;
  env: Record<string, string>;
}

export type ExecuteProjectCommandResult =
  | {
      status: 'executed';
      command: KeeraCommand;
      target: AgentTerminalTarget;
      cwd: string;
      payload: string;
    }
  | { status: 'empty'; target: AgentTerminalTarget }
  | { status: 'no_target' }
  | { status: 'cancelled' }
  | { status: 'error' };

export interface ExecuteProjectCommandOptions {
  explicitTarget?: AgentTerminalTarget;
  activeTerminalTarget?: AgentTerminalTarget;
  openAgentIds?: ReadonlySet<number>;
  getAvailableTargets: () => readonly AgentTerminalTarget[];
  pickTarget: (
    items: readonly AgentTargetPickItem[],
  ) => PromiseLike<AgentTargetPickItem | undefined> | AgentTargetPickItem | undefined;
  resolveWorktreeDirectory: (
    target: AgentTerminalTarget,
  ) => Promise<ValidAgentDirectoryResult> | ValidAgentDirectoryResult;
  listCommands: (projectId: number) => Promise<readonly KeeraCommand[]>;
  pickCommand: (
    items: readonly ProjectCommandPickItem[],
    target: AgentTerminalTarget,
  ) => PromiseLike<ProjectCommandPickItem | undefined> | ProjectCommandPickItem | undefined;
  runInWorktreeShell: (request: WorktreeShellExecutionRequest) => void | Promise<void>;
  showInfo: (message: string) => void;
  showWarning: (message: string) => void;
  showError: (prefix: string, error: unknown) => void;
}

function hasUnescapedTrailingBackslash(line: string): boolean {
  const trimmedRight = line.replace(/[ \t]+$/, '');
  let trailingSlashes = 0;
  for (let i = trimmedRight.length - 1; i >= 0 && trimmedRight[i] === '\\'; i -= 1) {
    trailingSlashes += 1;
  }
  return trailingSlashes % 2 === 1;
}

function stripTrailingBackslash(line: string): { text: string; hadSpaceBefore: boolean } {
  const trimmedRight = line.replace(/[ \t]+$/, '');
  const withoutSlash = trimmedRight.slice(0, -1);
  const hadSpaceBefore = /[ \t]$/.test(withoutSlash);
  return {
    text: withoutSlash.replace(/[ \t]+$/, ''),
    hadSpaceBefore,
  };
}

function endsWithShellContinuationOperator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) {
    return false;
  }
  return /(?:&&|\|\||\|&|\|)$/.test(trimmed);
}

function startsWithShellContinuationOperator(line: string): boolean {
  const trimmed = line.trim();
  return /^(?:&&|\|\||\|&|\||;)/.test(trimmed);
}

export function formatShellCommand(rawCommand: string): string {
  const normalized = rawCommand.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) {
    throw new Error('Command text is empty.');
  }

  const rawLines = normalized.split('\n');
  const logicalLines: string[] = [];
  let pendingBackslash: { hadSpaceBefore: boolean } | null = null;
  let pendingOperator = false;

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) {
      continue;
    }

    const hasContinuationSlash = hasUnescapedTrailingBackslash(rawLine);
    const stripped = hasContinuationSlash
      ? stripTrailingBackslash(rawLine)
      : { text: rawLine.replace(/[ \t]+$/, ''), hadSpaceBefore: false };
    const currentText = stripped.text.trimStart();
    const hadLeadingSpace = /^[ \t]/.test(rawLine);

    if (pendingBackslash !== null && logicalLines.length > 0) {
      const separator = pendingBackslash.hadSpaceBefore || hadLeadingSpace ? ' ' : '';
      logicalLines[logicalLines.length - 1] += `${separator}${currentText}`;
    } else if (
      (pendingOperator || startsWithShellContinuationOperator(currentText)) &&
      logicalLines.length > 0 &&
      !logicalLines[logicalLines.length - 1].trimStart().startsWith('#')
    ) {
      logicalLines[logicalLines.length - 1] += ` ${currentText}`;
    } else {
      logicalLines.push(currentText);
    }

    if (hasContinuationSlash) {
      pendingBackslash = { hadSpaceBefore: stripped.hadSpaceBefore };
      pendingOperator = false;
    } else {
      pendingBackslash = null;
      pendingOperator = endsWithShellContinuationOperator(logicalLines[logicalLines.length - 1]);
    }
  }

  const result = logicalLines.join('\n').trim();
  if (!result) {
    throw new Error('Command text is empty.');
  }
  return result;
}

export function buildWorktreeShellTerminalDescriptor(
  target: AgentTerminalTarget,
  command: Pick<KeeraCommand, 'label' | 'command'>,
  cwd: string,
  homeDir?: string,
): WorktreeShellTerminalDescriptor {
  const commandName =
    command.label.trim() ||
    command.command.replace(/\s+/g, ' ').trim().slice(0, 40) ||
    'Command';
  const env: Record<string, string> = {
    KEERA_WORKTREE: cwd,
    KEERA_AGENT_ID: String(target.agent.id),
  };
  const projectRoot = target.project.path?.trim()
    ? expandAndResolvePath(target.project.path, homeDir)
    : '';
  if (projectRoot) {
    env.KEERA_PROJECT_ROOT = projectRoot;
  }

  return {
    name: `Keera: ${commandName} (${target.agent.name})`,
    cwd,
    env,
  };
}

export function buildCommandQuickPickItems(
  commands: readonly KeeraCommand[],
): ProjectCommandPickItem[] {
  return commands.map((command) => {
    const icon =
      command.run?.status === 'running'
        ? '$(sync~spin)'
        : command.kind === 'setup'
          ? '$(tools)'
          : '$(play)';
    const metaParts: string[] = [];
    if (command.category) {
      metaParts.push(command.category);
    }
    if (command.kind === 'setup') {
      metaParts.push('setup');
    }
    if (command.shortcut) {
      metaParts.push(command.shortcut);
    }
    if (command.run?.status === 'running') {
      metaParts.push('running');
    }

    const preview = command.command.replace(/\s+/g, ' ').trim();
    const detail = command.description
      ? `$ ${preview} — ${command.description}`
      : `$ ${preview}`;

    return {
      label: `${icon} ${command.label || preview}`,
      description: metaParts.length > 0 ? metaParts.join(' · ') : undefined,
      detail,
      command,
    };
  });
}

export function buildAgentTargetPickItems(
  targets: readonly AgentTerminalTarget[],
  openAgentIds: ReadonlySet<number> = new Set(),
): AgentTargetPickItem[] {
  const sorted = [...targets].sort((a, b) => {
    const aOpen = openAgentIds.has(a.agent.id) ? 0 : 1;
    const bOpen = openAgentIds.has(b.agent.id) ? 0 : 1;
    if (aOpen !== bOpen) {
      return aOpen - bOpen;
    }
    return 0;
  });

  return sorted.map((target) => {
    const suffix = openAgentIds.has(target.agent.id) ? ' · terminal open' : '';
    return {
      label: target.agent.name,
      description: `${target.project.name} · ${target.agent.status}${suffix}`,
      target,
    };
  });
}

export async function executeProjectCommandFlow(
  options: ExecuteProjectCommandOptions,
): Promise<ExecuteProjectCommandResult> {
  let target = options.explicitTarget ?? options.activeTerminalTarget;

  if (!target) {
    const available = options.getAvailableTargets();
    if (available.length === 0) {
      options.showWarning(
        'No Keera agent terminal is active and no agents are available.',
      );
      return { status: 'no_target' };
    }
    const pickedTarget = await options.pickTarget(
      buildAgentTargetPickItems(available, options.openAgentIds),
    );
    if (!pickedTarget) {
      return { status: 'cancelled' };
    }
    target = pickedTarget.target;
  }

  let directoryResult: ValidAgentDirectoryResult;
  try {
    directoryResult = await options.resolveWorktreeDirectory(target);
  } catch (error) {
    options.showError('Failed to resolve agent worktree directory', error);
    return { status: 'error' };
  }

  if (!directoryResult.ok) {
    options.showError('Failed to resolve agent worktree directory', new Error(directoryResult.error));
    return { status: 'error' };
  }

  let commands: readonly KeeraCommand[];
  try {
    commands = await options.listCommands(target.project.id);
  } catch (error) {
    options.showError('Failed to load project commands', error);
    return { status: 'error' };
  }

  if (commands.length === 0) {
    options.showInfo(
      `No commands configured for project "${target.project.name}" in Keera.`,
    );
    return { status: 'empty', target };
  }

  const pickedCommand = await options.pickCommand(
    buildCommandQuickPickItems(commands),
    target,
  );
  if (!pickedCommand) {
    return { status: 'cancelled' };
  }

  let payload: string;
  try {
    payload = formatShellCommand(pickedCommand.command.command);
  } catch (error) {
    options.showError('Invalid project command', error);
    return { status: 'error' };
  }

  try {
    await options.runInWorktreeShell({
      target,
      command: pickedCommand.command,
      cwd: directoryResult.path,
      shellCommand: payload,
    });
  } catch (error) {
    options.showError('Failed to run project command', error);
    return { status: 'error' };
  }

  return {
    status: 'executed',
    command: pickedCommand.command,
    target,
    cwd: directoryResult.path,
    payload,
  };
}
