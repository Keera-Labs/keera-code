import * as vscode from 'vscode';
import WebSocket, { RawData } from 'ws';
import { buildWebSocketUrl } from './config';
import {
  AgentTerminalTarget,
  buildWorktreeShellTerminalDescriptor,
  WorktreeShellExecutionRequest,
} from './projectCommands';
import { KeeraAgent, KeeraProject } from './types';

interface ManagedSession {
  terminal: vscode.Terminal;
  pty: KeeraPseudoterminal;
  agentTarget?: AgentTerminalTarget;
  lastActiveSeq: number;
}

class KeeraPseudoterminal implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number | void>();

  public readonly onDidWrite: vscode.Event<string> = this.writeEmitter.event;
  public readonly onDidClose: vscode.Event<number | void> = this.closeEmitter.event;

  private ws: WebSocket | null = null;
  private dimensions: vscode.TerminalDimensions | undefined;
  private closed = false;
  private pendingInputs: string[] = [];

  constructor(
    private readonly wsUrl: string,
    private readonly label: string,
    private readonly onAgentEvent?: () => void,
  ) {}

  public open(initialDimensions: vscode.TerminalDimensions | undefined): void {
    this.dimensions = initialDimensions;
    this.connect();
  }

  public close(): void {
    this.closed = true;
    this.pendingInputs = [];
    if (this.ws) {
      try {
        this.ws.close(1000, 'VS Code terminal closed');
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.writeEmitter.dispose();
    this.closeEmitter.dispose();
  }

  public handleInput(data: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    }
  }

  public sendInput(data: string): boolean {
    if (this.closed) {
      return false;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(data);
      return true;
    }
    if (!this.ws || this.ws.readyState === WebSocket.CONNECTING) {
      this.pendingInputs.push(data);
      return true;
    }
    return false;
  }

  public setDimensions(dimensions: vscode.TerminalDimensions): void {
    this.dimensions = dimensions;
    this.sendResize(dimensions);
  }

  public restartCli(): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'restart_cli' }));
    }
  }

  private connect(): void {
    this.writeEmitter.fire(`\x1b[2m[Keera] Connecting to ${this.label}...\x1b[0m\r\n`);

    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;

    ws.on('open', () => {
      if (this.closed) {
        ws.close();
        return;
      }
      if (this.dimensions) {
        this.sendResize(this.dimensions);
      }
      this.flushPendingInputs();
    });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (this.closed) {
        return;
      }

      if (isBinary) {
        const text = Buffer.isBuffer(data)
          ? data.toString('utf8')
          : Array.isArray(data)
            ? Buffer.concat(data).toString('utf8')
            : Buffer.from(data).toString('utf8');
        this.writeEmitter.fire(text);
        return;
      }

      const text = typeof data === 'string' ? data : data.toString('utf8');
      this.handleControlFrame(text);
    });

    ws.on('error', (error: Error) => {
      if (this.closed) {
        return;
      }
      this.writeEmitter.fire(`\r\n\x1b[31m[Keera] Connection error: ${error.message}\x1b[0m\r\n`);
    });

    ws.on('close', (code: number, reasonBuf: Buffer) => {
      if (this.closed) {
        return;
      }
      const reason = reasonBuf.toString('utf8').trim();
      const suffix = reason ? ` (${reason})` : '';
      this.writeEmitter.fire(`\r\n\x1b[33m[Keera] Disconnected [code ${code}]${suffix}\x1b[0m\r\n`);
    });
  }

  private handleControlFrame(raw: string): void {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      this.writeEmitter.fire(raw);
      return;
    }

    const type = parsed.type;
    if (type === 'replay_start') {
      return;
    }
    if (type === 'replay_end') {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'replay_done' }));
      }
      if (this.dimensions) {
        this.sendResize(this.dimensions);
      }
      return;
    }
    if (type === 'error') {
      const msg = typeof parsed.message === 'string' ? parsed.message : 'Unknown error';
      this.writeEmitter.fire(`\r\n\x1b[31m[Keera] ${msg}\x1b[0m\r\n`);
      return;
    }
    if (type === 'agent_created' || type === 'claude_stopped') {
      this.onAgentEvent?.();
    }
  }

  private flushPendingInputs(): void {
    if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    while (this.pendingInputs.length > 0) {
      const next = this.pendingInputs.shift();
      if (next !== undefined) {
        this.ws.send(next);
      }
    }
  }

  private sendResize(dimensions: vscode.TerminalDimensions): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'resize',
          cols: dimensions.columns,
          rows: dimensions.rows,
          visible: true,
        }),
      );
    }
  }
}

export class KeeraTerminalManager implements vscode.Disposable {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly commandTerminals = new Map<vscode.Terminal, AgentTerminalTarget>();
  private readonly sessionsChangeEmitter = new vscode.EventEmitter<void>();
  public readonly onDidChangeSessions: vscode.Event<void> = this.sessionsChangeEmitter.event;
  private readonly closeSubscription: vscode.Disposable;
  private readonly activeTerminalSubscription: vscode.Disposable;
  private activeSequence = 0;

  constructor(
    private readonly getServerUrl: () => string,
    private readonly onAgentEvent: () => void,
  ) {
    this.closeSubscription = vscode.window.onDidCloseTerminal((closedTerminal) => {
      let changed = false;
      for (const [key, session] of this.sessions.entries()) {
        if (session.terminal === closedTerminal) {
          this.sessions.delete(key);
          changed = true;
          break;
        }
      }
      if (this.commandTerminals.delete(closedTerminal)) {
        changed = true;
      }
      if (changed) {
        this.sessionsChangeEmitter.fire();
      }
    });
    this.activeTerminalSubscription = vscode.window.onDidChangeActiveTerminal((activeTerminal) => {
      if (!activeTerminal) {
        return;
      }
      for (const session of this.sessions.values()) {
        if (session.terminal === activeTerminal) {
          session.lastActiveSeq = ++this.activeSequence;
          break;
        }
      }
    });
  }

  public openAgentTerminal(project: KeeraProject, agent: KeeraAgent): void {
    const key = `agent:${agent.id}`;
    const existing = this.sessions.get(key);
    if (existing) {
      existing.agentTarget = { project, agent };
      existing.lastActiveSeq = ++this.activeSequence;
      existing.terminal.show();
      return;
    }

    const wsUrl = buildWebSocketUrl(
      this.getServerUrl(),
      `/${encodeURIComponent(project.slug)}/ws`,
      { agent_id: agent.id },
    );

    const label = `Keera: ${agent.name} (${project.name})`;
    const pty = new KeeraPseudoterminal(wsUrl, label, this.onAgentEvent);
    const terminal = vscode.window.createTerminal({
      name: label,
      pty,
      iconPath: new vscode.ThemeIcon('hubot'),
    });

    this.sessions.set(key, {
      terminal,
      pty,
      agentTarget: { project, agent },
      lastActiveSeq: ++this.activeSequence,
    });
    this.sessionsChangeEmitter.fire();
    terminal.show();
  }

  public openEngineeringManagerTerminal(): void {
    const key = 'engineering-manager';
    const existing = this.sessions.get(key);
    if (existing) {
      existing.lastActiveSeq = ++this.activeSequence;
      existing.terminal.show();
      return;
    }

    const wsUrl = buildWebSocketUrl(this.getServerUrl(), '/engineering-manager/ws');
    const label = 'Keera: Engineering Manager';
    const pty = new KeeraPseudoterminal(wsUrl, label, this.onAgentEvent);
    const terminal = vscode.window.createTerminal({
      name: label,
      pty,
      iconPath: new vscode.ThemeIcon('organization'),
    });

    this.sessions.set(key, {
      terminal,
      pty,
      lastActiveSeq: ++this.activeSequence,
    });
    this.sessionsChangeEmitter.fire();
    terminal.show();
  }

  public isEngineeringManagerOpen(): boolean {
    return this.sessions.has('engineering-manager');
  }

  public getTargetAgentSession(): AgentTerminalTarget | undefined {
    const activeTarget = this.getActiveAgentSession();
    if (activeTarget) {
      return activeTarget;
    }

    let best: ManagedSession | undefined;
    for (const session of this.sessions.values()) {
      if (!session.agentTarget) {
        continue;
      }
      if (!best || session.lastActiveSeq > best.lastActiveSeq) {
        best = session;
      }
    }

    return best?.agentTarget;
  }

  public sendInputToAgent(agentId: number, data: string): boolean {
    const session = this.sessions.get(`agent:${agentId}`);
    if (!session) {
      return false;
    }
    session.lastActiveSeq = ++this.activeSequence;
    session.terminal.show(false);
    return session.pty.sendInput(data);
  }

  public restartAgentCli(agentId: number): boolean {
    const session = this.sessions.get(`agent:${agentId}`);
    if (!session) {
      return false;
    }
    session.pty.restartCli();
    session.terminal.show();
    return true;
  }

  public getAgentSessionForTerminal(
    terminal: vscode.Terminal | undefined,
  ): AgentTerminalTarget | undefined {
    if (!terminal) {
      return undefined;
    }
    for (const session of this.sessions.values()) {
      if (session.terminal === terminal && session.agentTarget) {
        return session.agentTarget;
      }
    }
    return this.commandTerminals.get(terminal);
  }

  public getActiveAgentSession(): AgentTerminalTarget | undefined {
    return this.getAgentSessionForTerminal(vscode.window.activeTerminal);
  }

  public getOpenAgentIds(): Set<number> {
    const ids = new Set<number>();
    for (const session of this.sessions.values()) {
      if (session.agentTarget) {
        ids.add(session.agentTarget.agent.id);
      }
    }
    return ids;
  }

  public runCommandInWorktreeShell(request: WorktreeShellExecutionRequest): vscode.Terminal {
    const descriptor = buildWorktreeShellTerminalDescriptor(
      request.target,
      request.command,
      request.cwd,
    );
    const terminal = vscode.window.createTerminal({
      name: descriptor.name,
      cwd: descriptor.cwd,
      env: descriptor.env,
      iconPath: new vscode.ThemeIcon('terminal'),
    });
    this.commandTerminals.set(terminal, request.target);
    this.sessionsChangeEmitter.fire();
    terminal.show(false);
    terminal.sendText(request.shellCommand, true);
    return terminal;
  }

  public dispose(): void {
    this.closeSubscription.dispose();
    this.activeTerminalSubscription.dispose();
    for (const session of this.sessions.values()) {
      session.terminal.dispose();
    }
    this.sessions.clear();
    for (const terminal of this.commandTerminals.keys()) {
      terminal.dispose();
    }
    this.commandTerminals.clear();
    this.sessionsChangeEmitter.dispose();
  }
}
