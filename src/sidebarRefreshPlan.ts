import { SidebarChange } from './sidebarSocket';

export interface SidebarRefreshPlan {
  full: boolean;
  inbox: boolean;
  agentProjectIds: number[] | 'all';
  tasks: boolean;
  worktrees: boolean;
}

export function planSidebarRefresh(
  changes: readonly SidebarChange[],
  activeProjectId: number | null,
): SidebarRefreshPlan {
  const touchesActive = (change: SidebarChange) =>
    activeProjectId !== null && (change.projectId === null || change.projectId === activeProjectId);
  const agentChanges = changes.filter((change) => change.scope === 'agents');
  const agentProjectIds = agentChanges.some((change) => change.projectId === null)
    ? 'all'
    : [...new Set(agentChanges.map((change) => change.projectId as number))];

  return {
    full: changes.some((change) => change.scope === 'projects'),
    inbox: changes.some((change) => change.scope === 'inbox'),
    agentProjectIds,
    tasks: changes.some((change) => change.scope === 'tasks' && touchesActive(change)),
    worktrees: agentChanges.some(touchesActive),
  };
}
