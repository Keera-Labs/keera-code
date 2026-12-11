import * as fs from 'fs';
import * as path from 'path';

export interface AgentFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface ListDirectoryOptions {
  ignoredNames?: ReadonlySet<string>;
}

export const DEFAULT_IGNORED_ENTRIES: ReadonlySet<string> = new Set([
  '.git',
  '.svn',
  '.hg',
  '.DS_Store',
  'Thumbs.db',
]);

export interface DeleteAgentOptions {
  agent: { id: number; name: string };
  project: { name: string };
  confirm: (message: string) => Promise<boolean>;
  deleteAgent: (agentId: number) => Promise<void>;
  refresh: () => Promise<void>;
  showError: (prefix: string, error: unknown) => void;
}

export async function listDirectoryEntries(
  dirPath: string,
  options: ListDirectoryOptions = {},
): Promise<AgentFileEntry[]> {
  const ignoredNames = options.ignoredNames ?? DEFAULT_IGNORED_ENTRIES;
  const dirents = await fs.promises.readdir(dirPath, { withFileTypes: true });
  const entries: AgentFileEntry[] = [];

  for (const dirent of dirents) {
    if (ignoredNames.has(dirent.name)) {
      continue;
    }
    const fullPath = path.join(dirPath, dirent.name);
    let isDirectory = dirent.isDirectory();
    if (!isDirectory && dirent.isSymbolicLink()) {
      try {
        const stats = await fs.promises.stat(fullPath);
        isDirectory = stats.isDirectory();
      } catch {
        isDirectory = false;
      }
    }
    entries.push({
      name: dirent.name,
      path: fullPath,
      isDirectory,
    });
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return (
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) ||
      a.name.localeCompare(b.name)
    );
  });

  return entries;
}

export async function confirmAndDeleteAgent(options: DeleteAgentOptions): Promise<boolean> {
  const confirmed = await options.confirm(
    `Delete agent "${options.agent.name}" from ${options.project.name}?`,
  );
  if (!confirmed) {
    return false;
  }

  try {
    await options.deleteAgent(options.agent.id);
    await options.refresh();
    return true;
  } catch (error) {
    options.showError('Failed to delete agent', error);
    return false;
  }
}
