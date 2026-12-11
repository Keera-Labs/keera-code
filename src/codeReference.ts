import * as path from 'path';
import { expandAndResolvePath, resolveAgentDirectory } from './agentFolder';
import { KeeraAgent, KeeraProject, KeeraWorktree } from './types';

export const REFERENCE_SELECTION_COMMAND = 'keera.referenceSelectionInAgent';

export interface SelectionRange {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

export interface ActiveEditorContext {
  uriScheme: string;
  fsPath: string;
  isUntitled: boolean;
  selection: SelectionRange;
}

export interface AgentTarget {
  project: KeeraProject;
  agent: KeeraAgent;
}

export interface ReferenceSelectionDependencies {
  getActiveEditor: () => ActiveEditorContext | undefined;
  getActiveAgentTarget: () => AgentTarget | undefined;
  listAvailableAgents: () => AgentTarget[];
  isConnected: () => boolean;
  pickAgent: (candidates: readonly AgentTarget[]) => Promise<AgentTarget | undefined>;
  openAgentTerminal: (project: KeeraProject, agent: KeeraAgent) => void;
  sendInputToAgent: (agentId: number, text: string) => boolean;
  getWorktrees: (projectId: number) => Promise<readonly KeeraWorktree[]> | readonly KeeraWorktree[];
  showWarning: (message: string) => void;
  showInfo: (message: string) => void;
  isDirectory?: (candidatePath: string) => boolean;
  homeDir?: string;
}

export function normalizeToForwardSlashes(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function computeOneBasedLineRange(selection: SelectionRange): LineRange {
  let startLine = selection.startLine;
  let startCharacter = selection.startCharacter;
  let endLine = selection.endLine;
  let endCharacter = selection.endCharacter;

  if (endLine < startLine || (endLine === startLine && endCharacter < startCharacter)) {
    [startLine, endLine] = [endLine, startLine];
    [startCharacter, endCharacter] = [endCharacter, startCharacter];
  }

  let effectiveEndLine = endLine;
  if (endLine > startLine && endCharacter === 0) {
    effectiveEndLine = endLine - 1;
  }

  return {
    startLine: startLine + 1,
    endLine: effectiveEndLine + 1,
  };
}

export function formatReferencePath(
  filePath: string,
  rootDirectory?: string | null,
  homeDir?: string,
): string {
  const resolvedFile = expandAndResolvePath(filePath, homeDir);
  if (!resolvedFile) {
    return '';
  }

  if (rootDirectory && rootDirectory.trim()) {
    const resolvedRoot = expandAndResolvePath(rootDirectory, homeDir);
    if (resolvedRoot) {
      const relative = path.relative(resolvedRoot, resolvedFile);
      const isInsideRoot =
        relative !== '' &&
        relative !== '..' &&
        !relative.startsWith(`..${path.sep}`) &&
        !relative.startsWith('../') &&
        !path.isAbsolute(relative);
      if (isInsideRoot) {
        return normalizeToForwardSlashes(relative);
      }
    }
  }

  return normalizeToForwardSlashes(resolvedFile);
}

export function formatCodeReference(options: {
  filePath: string;
  selection: SelectionRange;
  rootDirectory?: string | null;
  homeDir?: string;
}): string {
  const displayPath = formatReferencePath(options.filePath, options.rootDirectory, options.homeDir);
  const { startLine, endLine } = computeOneBasedLineRange(options.selection);
  const lineSuffix = startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
  return `@${displayPath}#${lineSuffix}`;
}

export async function referenceSelectionInAgent(
  deps: ReferenceSelectionDependencies,
): Promise<{ sent: boolean; reference?: string; agentId?: number }> {
  const editor = deps.getActiveEditor();
  if (!editor) {
    deps.showWarning('No active editor. Open a file to reference code in a Keera agent.');
    return { sent: false };
  }

  if (editor.isUntitled) {
    deps.showWarning('Save the untitled file before referencing it in a Keera agent.');
    return { sent: false };
  }

  if (editor.uriScheme !== 'file' || !editor.fsPath.trim()) {
    deps.showWarning('Only local files on disk can be referenced in a Keera agent.');
    return { sent: false };
  }

  let target = deps.getActiveAgentTarget();
  let needsOpen = false;

  if (!target) {
    const candidates = deps.listAvailableAgents();
    if (candidates.length === 0) {
      if (!deps.isConnected()) {
        deps.showWarning('Not connected to Keera. Check your server connection and try again.');
      } else {
        deps.showInfo('No Keera agents available. Spawn an agent first to reference code.');
      }
      return { sent: false };
    }

    target = await deps.pickAgent(candidates);
    if (!target) {
      return { sent: false };
    }
    needsOpen = true;
  }

  let worktrees: readonly KeeraWorktree[] = [];
  try {
    worktrees = await deps.getWorktrees(target.project.id);
  } catch {
    worktrees = [];
  }

  const directoryResolution = resolveAgentDirectory({
    agent: target.agent,
    project: target.project,
    worktrees,
    isDirectory: deps.isDirectory,
    homeDir: deps.homeDir,
  });

  const reference = formatCodeReference({
    filePath: editor.fsPath,
    selection: editor.selection,
    rootDirectory: directoryResolution?.path ?? target.project.path,
    homeDir: deps.homeDir,
  });

  if (needsOpen) {
    deps.openAgentTerminal(target.project, target.agent);
  }

  const delivered = deps.sendInputToAgent(target.agent.id, `${reference} `);
  if (!delivered) {
    deps.showWarning(
      `Agent terminal "${target.agent.name}" is disconnected. Reopen the terminal and try again.`,
    );
    return { sent: false };
  }

  return {
    sent: true,
    reference,
    agentId: target.agent.id,
  };
}
