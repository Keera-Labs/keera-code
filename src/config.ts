import * as vscode from 'vscode';
import {
  DEFAULT_SERVER_URL,
  buildWebSocketUrl,
  isLoopbackHost,
  validateServerUrl,
} from './urlUtils';

export { buildWebSocketUrl, isLoopbackHost, validateServerUrl };

export interface KeeraConfig {
  serverUrl: string;
}

export function getKeeraConfig(): KeeraConfig {
  const cfg = vscode.workspace.getConfiguration('keera');
  const rawUrl = cfg.get<string>('serverUrl', DEFAULT_SERVER_URL);
  const parsed = validateServerUrl(rawUrl);
  const normalizedUrl = parsed.toString().replace(/\/+$/, '');

  return {
    serverUrl: normalizedUrl,
  };
}
