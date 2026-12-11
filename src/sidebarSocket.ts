import WebSocket from 'ws';
import { buildWebSocketUrl } from './urlUtils';

export const SIDEBAR_CHANGED_EVENT = 'changed';
export const REVERB_APP_KEY = 'local';
export const PUSHER_PROTOCOL_VERSION = 7;

export type SidebarScope = 'agents' | 'inbox' | 'tasks' | 'projects';

export const SIDEBAR_SCOPES: readonly SidebarScope[] = ['agents', 'inbox', 'tasks', 'projects'];

export interface SidebarChange {
  scope: SidebarScope;
  projectId: number | null;
}

export interface SidebarSocketHandlers {
  onChanges(changes: SidebarChange[]): void;
  onConnected(): void;
  onDisconnected(reason: string): void;
}

export interface SidebarSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  terminate(): void;
  on(event: 'message', listener: (data: WebSocket.RawData) => void): unknown;
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface SidebarSocketOptions {
  createSocket?: (url: string) => SidebarSocketLike;
  coalesceMs?: number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  pongTimeoutMs?: number;
}

const DEFAULT_COALESCE_MS = 250;
const DEFAULT_BASE_RECONNECT_DELAY_MS = 1000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30000;
const DEFAULT_PONG_TIMEOUT_MS = 30000;
const DEFAULT_ACTIVITY_TIMEOUT_S = 120;
const OPEN = 1;

export function sidebarChannel(scope: SidebarScope): string {
  return `sidebar-${scope}`;
}

export function buildSidebarSocketUrl(serverUrl: string): string {
  return buildWebSocketUrl(serverUrl, `/app/${REVERB_APP_KEY}`, {
    protocol: PUSHER_PROTOCOL_VERSION,
    client: 'keera-vscode',
  });
}

export function reconnectDelayMs(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
}

interface PusherFrame {
  event: string;
  channel?: string;
  data: Record<string, unknown>;
}

export function parsePusherFrame(raw: string): PusherFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const frame = parsed as Record<string, unknown>;
  if (typeof frame.event !== 'string') {
    return null;
  }
  return {
    event: frame.event,
    channel: typeof frame.channel === 'string' ? frame.channel : undefined,
    data: parseFrameData(frame.data),
  };
}

function parseFrameData(data: unknown): Record<string, unknown> {
  if (typeof data === 'string') {
    try {
      return parseFrameData(JSON.parse(data));
    } catch {
      return {};
    }
  }
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
}

export function sidebarChangeFromFrame(frame: PusherFrame): SidebarChange | null {
  if (frame.event !== SIDEBAR_CHANGED_EVENT || !frame.channel) {
    return null;
  }
  const scope = SIDEBAR_SCOPES.find((candidate) => sidebarChannel(candidate) === frame.channel);
  if (!scope) {
    return null;
  }
  const projectId = frame.data.project_id;
  return { scope, projectId: typeof projectId === 'number' ? projectId : null };
}

export class SidebarSocket {
  private socket: SidebarSocketLike | undefined;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private flushTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private pongTimer: NodeJS.Timeout | undefined;
  private activityTimeoutMs = DEFAULT_ACTIVITY_TIMEOUT_S * 1000;
  private pendingChanges: SidebarChange[] = [];
  private established = false;
  private disposed = false;

  private readonly createSocket: (url: string) => SidebarSocketLike;
  private readonly coalesceMs: number;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly pongTimeoutMs: number;

  constructor(
    private readonly getServerUrl: () => string,
    private readonly handlers: SidebarSocketHandlers,
    options: SidebarSocketOptions = {},
  ) {
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url));
    this.coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS;
    this.baseReconnectDelayMs = options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY_MS;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
    this.pongTimeoutMs = options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
  }

  public get isConnected(): boolean {
    return this.established;
  }

  public start(): void {
    if (this.disposed || this.socket) {
      return;
    }
    this.connect();
  }

  public reconnectNow(): void {
    if (this.disposed || this.established) {
      return;
    }
    this.reconnectAttempt = 0;
    this.teardownSocket();
    this.connect();
  }

  public restart(): void {
    if (this.disposed) {
      return;
    }
    this.reconnectAttempt = 0;
    this.teardownSocket();
    this.connect();
  }

  public dispose(): void {
    this.disposed = true;
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.pendingChanges = [];
    this.teardownSocket();
  }

  private connect(): void {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;

    let socket: SidebarSocketLike;
    try {
      socket = this.createSocket(buildSidebarSocketUrl(this.getServerUrl()));
    } catch (error) {
      this.handleClose(error instanceof Error ? error.message : 'Unable to open live updates');
      return;
    }
    this.socket = socket;

    socket.on('message', (data) => {
      if (this.socket === socket) {
        this.handleMessage(rawDataToString(data));
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', (code, reason) => {
      if (this.socket !== socket) {
        return;
      }
      const detail = reason.toString('utf8').trim();
      this.handleClose(`Live updates disconnected [code ${code}]${detail ? ` (${detail})` : ''}`);
    });
  }

  private handleMessage(raw: string): void {
    const frame = parsePusherFrame(raw);
    if (!frame) {
      return;
    }
    this.resetIdleTimer();

    if (frame.event === 'pusher:connection_established') {
      this.handleEstablished(frame.data);
      return;
    }
    if (frame.event === 'pusher:ping') {
      this.send({ event: 'pusher:pong', data: {} });
      return;
    }
    const change = sidebarChangeFromFrame(frame);
    if (change) {
      this.queueChange(change);
    }
  }

  private handleEstablished(data: Record<string, unknown>): void {
    const activityTimeout = data.activity_timeout;
    if (typeof activityTimeout === 'number' && activityTimeout > 0) {
      this.activityTimeoutMs = activityTimeout * 1000;
      this.resetIdleTimer();
    }
    for (const scope of SIDEBAR_SCOPES) {
      this.send({ event: 'pusher:subscribe', data: { channel: sidebarChannel(scope) } });
    }
    this.reconnectAttempt = 0;
    this.established = true;
    this.handlers.onConnected();
  }

  private queueChange(change: SidebarChange): void {
    this.pendingChanges.push(change);
    this.flushTimer ??= setTimeout(() => this.flush(), this.coalesceMs);
  }

  private flush(): void {
    this.flushTimer = undefined;
    const changes = this.pendingChanges;
    this.pendingChanges = [];
    if (changes.length > 0 && !this.disposed) {
      this.handlers.onChanges(changes);
    }
  }

  private handleClose(reason: string): void {
    this.teardownSocket();
    if (this.disposed) {
      return;
    }
    this.handlers.onDisconnected(reason);
    const delay = reconnectDelayMs(
      this.reconnectAttempt,
      this.baseReconnectDelayMs,
      this.maxReconnectDelayMs,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private resetIdleTimer(): void {
    clearTimeout(this.idleTimer);
    clearTimeout(this.pongTimer);
    this.pongTimer = undefined;
    this.idleTimer = setTimeout(() => this.probeConnection(), this.activityTimeoutMs);
  }

  private probeConnection(): void {
    this.send({ event: 'pusher:ping', data: {} });
    this.pongTimer = setTimeout(() => {
      const socket = this.socket;
      if (socket) {
        this.handleClose('Live updates timed out');
        socket.terminate();
      }
    }, this.pongTimeoutMs);
  }

  private send(frame: { event: string; data: Record<string, unknown> }): void {
    if (this.socket && this.socket.readyState === OPEN) {
      this.socket.send(JSON.stringify(frame));
    }
  }

  private teardownSocket(): void {
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.pongTimer);
    this.reconnectTimer = undefined;
    this.idleTimer = undefined;
    this.pongTimer = undefined;
    this.established = false;
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      try {
        socket.close();
      } catch {
        socket.terminate();
      }
    }
  }
}

function rawDataToString(data: WebSocket.RawData): string {
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  return Buffer.from(data).toString('utf8');
}
