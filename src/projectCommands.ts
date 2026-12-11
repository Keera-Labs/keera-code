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

export type ExecuteProjectCommandResult =
  | { status: 'executed'; command: KeeraCommand; target: AgentTerminalTarget; payload: string }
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
  listCommands: (projectId: number) => Promise<readonly KeeraCommand[]>;
  pickCommand: (
    items: readonly ProjectCommandPickItem[],
    target: AgentTerminalTarget,
  ) => PromiseLike<ProjectCommandPickItem | undefined> | ProjectCommandPickItem | undefined;
  runInAgentTerminal: (target: AgentTerminalTarget, payload: string) => void | Promise<void>;
  showInfo: (message: string) => void;
  showWarning: (message: string) => void;
  showError: (prefix: string, error: unknown) => void;
}

export function formatTerminalCommand(rawCommand: string): string {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    throw new Error('Command text is empty.');
  }
  const normalized = trimmed.replace(/\r\n/g, '\r').replace(/\n/g, '\r');
  return `${normalized}\r`;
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

    const detail = command.description
      ? `$ ${command.command} — ${command.description}`
      : `$ ${command.command}`;

    return {
      label: `${icon} ${command.label || command.command}`,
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
    payload = formatTerminalCommand(pickedCommand.command.command);
  } catch (error) {
    options.showError('Invalid project command', error);
    return { status: 'error' };
  }

  try {
    await options.runInAgentTerminal(target, payload);
  } catch (error) {
    options.showError('Failed to run project command', error);
    return { status: 'error' };
  }

  return {
    status: 'executed',
    command: pickedCommand.command,
    target,
    payload,
  };
}
