import * as vscode from 'vscode';
import {
  DEFAULT_SERVER_URL,
  buildWebSocketUrl,
  isLoopbackHost,
  validateServerUrl,
} from './urlUtils';

export { buildWebSocketUrl, isLoopbackHost, validateServerUrl };

const DEFAULT_POLL_INTERVAL_MS = 5000;
const MIN_POLL_INTERVAL_MS = 2000;
const MAX_POLL_INTERVAL_MS = 60000;

export interface KeeraConfig {
  serverUrl: string;
  pollIntervalMs: number;
}

export function getKeeraConfig(): KeeraConfig {
  const cfg = vscode.workspace.getConfiguration('keera');
  const rawUrl = cfg.get<string>('serverUrl', DEFAULT_SERVER_URL);
  const parsed = validateServerUrl(rawUrl);
  const normalizedUrl = parsed.toString().replace(/\/+$/, '');

  const rawPoll = cfg.get<number>('pollIntervalMs', DEFAULT_POLL_INTERVAL_MS);
  const pollIntervalMs = Math.min(
    MAX_POLL_INTERVAL_MS,
    Math.max(MIN_POLL_INTERVAL_MS, Number.isFinite(rawPoll) ? rawPoll : DEFAULT_POLL_INTERVAL_MS),
  );

  return {
    serverUrl: normalizedUrl,
    pollIntervalMs,
  };
}
