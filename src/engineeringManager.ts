export const ENGINEERING_MANAGER_VIEW_ID = 'keera.engineeringManagerView';
export const OPEN_ENGINEERING_MANAGER_COMMAND = 'keera.openEngineeringManager';
export const ENGINEERING_MANAGER_CONTEXT_VALUE = 'keeraEngineeringManager';

export interface EngineeringManagerItemState {
  connected: boolean;
  lastError?: string | null;
  activeSession?: boolean;
}

export interface EngineeringManagerItemDescriptor {
  label: string;
  description: string;
  tooltip: string;
  icon: string;
  contextValue: string;
  command: string;
  commandTitle: string;
}

export function buildEngineeringManagerItem(
  state: EngineeringManagerItemState,
): EngineeringManagerItemDescriptor {
  if (!state.connected) {
    return {
      label: 'Open Engineering Manager',
      description: 'offline',
      tooltip: state.lastError
        ? `Open Engineering Manager panel (${state.lastError})`
        : 'Open Engineering Manager panel (Keera server offline)',
      icon: 'organization',
      contextValue: ENGINEERING_MANAGER_CONTEXT_VALUE,
      command: OPEN_ENGINEERING_MANAGER_COMMAND,
      commandTitle: 'Open Engineering Manager',
    };
  }

  return {
    label: 'Open Engineering Manager',
    description: state.activeSession ? 'open' : 'ready',
    tooltip: state.activeSession
      ? 'Focus the Engineering Manager panel'
      : 'Open the Engineering Manager panel',
    icon: 'organization',
    contextValue: ENGINEERING_MANAGER_CONTEXT_VALUE,
    command: OPEN_ENGINEERING_MANAGER_COMMAND,
    commandTitle: 'Open Engineering Manager',
  };
}
