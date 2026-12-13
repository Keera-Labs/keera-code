import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import http from 'node:http';
import * as os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  confirmAndDeleteAgent,
  listDirectoryEntries,
} from '../src/agentFiles';
import {
  AgentClickHandler,
  openAgentDirectory,
  resolveAgentDirectory,
  resolveValidAgentDirectory,
} from '../src/agentFolder';
import {
  AGENT_GIT_CHANGES_VIEW_ID,
  buildCommitFileDiffDescriptor,
  buildDiffDescriptor,
  buildGitContentUriQuery,
  buildGitDecorationUriQuery,
  buildMultiDiffTitle,
  COMMIT_AGENT_GIT_CHANGES_COMMAND,
  commitWorktreeChanges,
  defaultExecGit,
  DiffEntryDescriptor,
  formatAgentGitViewDescription,
  formatCommitDescription,
  formatCommitRefs,
  formatFileParentDir,
  formatGitChangeStatusLabel,
  getGitChangeDecorationSpec,
  GitCommitEntry,
  GitFileChange,
  iconForGitChangeKind,
  inspectCommitFiles,
  inspectGitChanges,
  inspectGitCommits,
  OPEN_ALL_AGENT_GIT_DIFFS_COMMAND,
  parseGitContentUriQuery,
  parseGitDecorationUriQuery,
  parseGitLogOutput,
  parseGitNameStatusZ,
  parseGitStatusPorcelainZ,
  parseGitUntrackedZ,
  presentAgentGitChanges,
  readGitFileAtRef,
  REFRESH_AGENT_GIT_CHANGES_COMMAND,
  VIEW_AGENT_GIT_CHANGES_COMMAND,
} from '../src/agentGitChanges';
import {
  isAlreadyActiveSingleFolderWorkspace,
  OPEN_FOLDER_SAME_WINDOW_OPTIONS,
  SWITCH_AGENT_WORKSPACE_COMMAND,
  switchCurrentWorkspaceToAgent,
} from '../src/agentWorkspace';
import {
  computeOneBasedLineRange,
  formatCodeReference,
  formatReferencePath,
  REFERENCE_SELECTION_COMMAND,
  referenceSelectionInAgent,
} from '../src/codeReference';
import {
  buildEngineeringManagerItem,
  ENGINEERING_MANAGER_CONTEXT_VALUE,
  ENGINEERING_MANAGER_VIEW_ID,
  OPEN_ENGINEERING_MANAGER_COMMAND,
} from '../src/engineeringManager';
import { KeeraApiError, KeeraClient } from '../src/keeraClient';
import {
  classifyWorktreeRemoveError,
  confirmAndDeleteWorktree,
  DELETE_WORKTREE_COMMAND,
  formatWorktreeDisplayName,
  inspectWorktreeDirtyState,
  isMainWorktreeTarget,
  MAIN_WORKTREE_CONTEXT_VALUE,
  removeGitWorktree,
  resolveMainRepoRoot,
  WORKTREE_CONTEXT_VALUE,
} from '../src/worktreeActions';
import {
  AGENT_TERMINAL_ACTIVE_CONTEXT,
  AgentTerminalTarget,
  buildAgentTargetPickItems,
  buildCommandQuickPickItems,
  buildWorktreeShellTerminalDescriptor,
  executeProjectCommandFlow,
  formatShellCommand,
  RUN_PROJECT_COMMAND_ID,
  WorktreeShellExecutionRequest,
} from '../src/projectCommands';
import {
  filterSidebarProjects,
  isProjectHidden,
  mergeProjectVisibility,
} from '../src/projectFilter';
import {
  buildSettingsHtml,
  escapeHtml,
  ExtensionPackageManifest,
  extractKeeraSettings,
  extractKeeraShortcuts,
  formatKeybindingParts,
  generateNonce,
  humanizeCamelCase,
  OPEN_SETTINGS_COMMAND,
  resolvePlatformKeybinding,
  serializeJsonForHtmlScript,
  validateSettingValue,
} from '../src/settings';
import {
  KeeraAgent,
  KeeraCommand,
  KeeraProject,
  KeeraWorktree,
  normalizeAgent,
  normalizeCommand,
  normalizeQuestion,
  normalizeTask,
} from '../src/types';
import { buildWebSocketUrl, isLoopbackHost, validateServerUrl } from '../src/urlUtils';
import { planSidebarRefresh } from '../src/sidebarRefreshPlan';
import {
  buildSidebarSocketUrl,
  parsePusherFrame,
  reconnectDelayMs,
  SidebarChange,
  sidebarChangeFromFrame,
  SidebarSocket,
} from '../src/sidebarSocket';
import { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket as WsClient } from 'ws';

describe('urlUtils', () => {
  it('validates http and https URLs and rejects other schemes', () => {
    assert.equal(validateServerUrl('http://127.0.0.1:4545').origin, 'http://127.0.0.1:4545');
    assert.equal(validateServerUrl('https://keera.example.com/').origin, 'https://keera.example.com');
    assert.throws(() => validateServerUrl('file:///etc/passwd'), /http:\/\/ or https:\/\//);
    assert.throws(() => validateServerUrl('javascript:alert(1)'), /http:\/\/ or https:\/\//);
    assert.throws(() => validateServerUrl('not a url'), /Invalid Keera server URL/);
  });

  it('detects loopback hosts accurately', () => {
    assert.equal(isLoopbackHost('127.0.0.1'), true);
    assert.equal(isLoopbackHost('localhost'), true);
    assert.equal(isLoopbackHost('::1'), true);
    assert.equal(isLoopbackHost('192.168.1.10'), false);
    assert.equal(isLoopbackHost('keera.example.com'), false);
  });

  it('builds ws and wss URLs with encoded query parameters', () => {
    assert.equal(
      buildWebSocketUrl('http://127.0.0.1:4545', '/my-app/ws', { agent_id: 42 }),
      'ws://127.0.0.1:4545/my-app/ws?agent_id=42',
    );
    assert.equal(
      buildWebSocketUrl('https://keera.example.com', '/engineering-manager/ws'),
      'wss://keera.example.com/engineering-manager/ws',
    );
  });
});

describe('JSON:API normalizers', () => {
  it('normalizes agent JSON:API resources including stringified flags and integer booleans', () => {
    const agent = normalizeAgent({
      type: 'agents',
      id: '7',
      attributes: {
        project_id: 3,
        name: 'Backend Engineer',
        slug: 'backend-engineer',
        provider: 'claude',
        model: 'claude-opus-5',
        agent_type: 'software_engineer',
        status: 'running',
        flags: '{"plan_mode":true,"max_turns":20}',
        dangerously_skip_permissions: 1,
        plan_mode: 0,
      },
    });

    assert.equal(agent.id, 7);
    assert.equal(agent.project_id, 3);
    assert.equal(agent.flags.plan_mode, true);
    assert.equal(agent.flags.max_turns, 20);
    assert.equal(agent.dangerously_skip_permissions, true);
    assert.equal(agent.plan_mode, false);
  });

  it('normalizes inbox question resources', () => {
    const question = normalizeQuestion({
      id: '19',
      attributes: {
        agent_id: 7,
        project_id: 3,
        kind: 'permission',
        question: 'Allow running npm test?',
        header: 'Bash',
        options: [{ label: 'Allow', description: 'Run once', recommended: true }],
        multi_select: false,
        status: 'pending',
        agent_name: 'QA',
        project_name: 'Keera',
      },
    });

    assert.equal(question.id, 19);
    assert.equal(question.kind, 'permission');
    assert.equal(question.options.length, 1);
    assert.equal(question.options[0].recommended, true);
    assert.equal(question.agent_name, 'QA');
  });

  it('normalizes task resources', () => {
    const task = normalizeTask({
      type: 'tasks',
      id: '101',
      attributes: {
        project_id: 3,
        title: 'Build VS Code client',
        body: 'Implement sidebar and terminal bridge',
        status: 'in_progress',
        priority: 'high',
        assignees: ['Backend Engineer'],
      },
    });

    assert.equal(task.id, 101);
    assert.equal(task.status, 'in_progress');
    assert.deepEqual(task.assignees, ['Backend Engineer']);
  });

  it('normalizes project command resources with optional run metadata', () => {
    const command = normalizeCommand({
      type: 'commands',
      id: '14',
      attributes: {
        project_id: 3,
        label: 'Run Unit Tests',
        command: 'npm test',
        description: 'Execute test suite',
        category: 'Test',
        shortcut: 'Cmd+T',
        kind: 'run',
        run: {
          id: 'run-1',
          command_id: 14,
          label: 'Run Unit Tests',
          command: 'npm test',
          worktree: '/tmp/wt-1',
          status: 'running',
          exit_code: null,
          started_at: '2026-12-10T20:00:00Z',
          ended_at: null,
          duration_ms: null,
          timeout_seconds: 120,
        },
      },
    });

    assert.equal(command.id, 14);
    assert.equal(command.project_id, 3);
    assert.equal(command.label, 'Run Unit Tests');
    assert.equal(command.command, 'npm test');
    assert.equal(command.category, 'Test');
    assert.equal(command.shortcut, 'Cmd+T');
    assert.equal(command.kind, 'run');
    assert.equal(command.run?.status, 'running');
    assert.equal(command.run?.worktree, '/tmp/wt-1');

    const setupCommand = normalizeCommand({
      type: 'commands',
      id: '15',
      attributes: {
        project_id: 3,
        label: 'Install Dependencies',
        command: 'npm install',
        kind: 'setup',
        run: null,
      },
    });
    assert.equal(setupCommand.category, 'General');
    assert.equal(setupCommand.kind, 'setup');
    assert.equal(setupCommand.run, null);
  });
});

describe('projectFilter', () => {
  const sampleProjects: KeeraProject[] = [
    {
      id: 1,
      name: 'Keera Web',
      slug: 'keera-web',
      path: '/repos/keera-web',
      language: 'typescript',
      workspace_id: 1,
      claude_status: 'idle',
      hidden: false,
    },
    {
      id: 2,
      name: 'Keera Legacy',
      slug: 'keera-legacy',
      path: '/repos/archive/keera-legacy',
      language: 'python',
      workspace_id: 1,
      claude_status: 'idle',
      hidden: true,
    },
    {
      id: 3,
      name: 'Billing API',
      slug: 'billing-api',
      path: '/repos/billing-api',
      language: 'go',
      workspace_id: null,
      claude_status: 'running',
      hidden: false,
    },
    {
      id: 4,
      name: 'Secret Billing Worker',
      slug: 'billing-worker',
      path: '/repos/hidden/billing-worker',
      language: 'go',
      workspace_id: null,
      claude_status: 'idle',
      hidden: true,
    },
  ];

  it('excludes hidden projects from the default sidebar list', () => {
    const visible = filterSidebarProjects(sampleProjects, '');
    assert.deepEqual(
      visible.map((project) => project.id),
      [1, 3],
    );
    assert.equal(visible.every((project) => !isProjectHidden(project)), true);
  });

  it('searches across both visible and hidden projects by name, slug, and path', () => {
    const byName = filterSidebarProjects(sampleProjects, 'keera');
    assert.deepEqual(
      byName.map((project) => project.id),
      [1, 2],
    );

    const bySlug = filterSidebarProjects(sampleProjects, 'BILLING-WORKER');
    assert.deepEqual(
      bySlug.map((project) => project.id),
      [4],
    );

    const byPath = filterSidebarProjects(sampleProjects, '/repos/archive/');
    assert.deepEqual(
      byPath.map((project) => project.id),
      [2],
    );
  });

  it('restores hidden-project exclusion when the search query is cleared', () => {
    const searched = filterSidebarProjects(sampleProjects, 'billing');
    assert.deepEqual(
      searched.map((project) => project.id),
      [3, 4],
    );

    const cleared = filterSidebarProjects(sampleProjects, '   ');
    assert.deepEqual(
      cleared.map((project) => project.id),
      [1, 3],
    );
  });

  it('derives hidden state by comparing visible and include_hidden project lists', () => {
    const visibleResponse: KeeraProject[] = [
      {
        id: 1,
        name: 'Visible App',
        slug: 'visible-app',
        path: '/tmp/visible-app',
        language: 'typescript',
        workspace_id: null,
        claude_status: 'idle',
      },
    ];
    const allResponse: KeeraProject[] = [
      ...visibleResponse,
      {
        id: 2,
        name: 'Hidden App',
        slug: 'hidden-app',
        path: '/tmp/hidden-app',
        language: 'python',
        workspace_id: null,
        claude_status: 'idle',
      },
    ];

    const merged = mergeProjectVisibility(visibleResponse, allResponse);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].hidden, false);
    assert.equal(merged[1].hidden, true);
    assert.deepEqual(
      filterSidebarProjects(merged, '').map((p) => p.id),
      [1],
    );
    assert.deepEqual(
      filterSidebarProjects(merged, 'app').map((p) => p.id),
      [1, 2],
    );
  });
});

describe('KeeraClient', () => {
  let server: http.Server;
  let baseUrl: string;
  let client: KeeraClient;
  let visibilityUpdates: Array<{ projectId: number; hidden: boolean }> = [];
  let deletedAgentIds: number[] = [];

  before(async () => {
    visibilityUpdates = [];
    deletedAgentIds = [];
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/api/projects') {
        const page = Number(url.searchParams.get('page') ?? '1');
        const includeHidden = url.searchParams.get('include_hidden') === '1';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (page === 1) {
          const items = Array.from({ length: 10 }, (_, idx) => ({
            id: idx + 1,
            name: `Project ${idx + 1}`,
            slug: `project-${idx + 1}`,
            path: `/tmp/project-${idx + 1}`,
            language: 'typescript',
            workspace_id: null,
            claude_status: 'idle',
          }));
          res.end(JSON.stringify(items));
        } else {
          const secondPage = [
            {
              id: 11,
              name: 'Project 11',
              slug: 'project-11',
              path: '/tmp/project-11',
              language: 'python',
              workspace_id: 1,
              claude_status: 'running',
            },
          ];
          if (includeHidden) {
            secondPage.push({
              id: 12,
              name: 'Hidden Project 12',
              slug: 'hidden-project-12',
              path: '/tmp/hidden-project-12',
              language: 'rust',
              workspace_id: 1,
              claude_status: 'idle',
            });
          }
          res.end(JSON.stringify(secondPage));
        }
        return;
      }

      if (req.method === 'PATCH' && /^\/api\/projects\/\d+\/visibility$/.test(url.pathname)) {
        const projectId = Number(url.pathname.split('/')[3]);
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          const parsed = JSON.parse(body) as { hidden: boolean };
          visibilityUpdates.push({ projectId, hidden: parsed.hidden });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: {
                type: 'projects',
                id: String(projectId),
                attributes: {
                  hidden: parsed.hidden,
                  last_opened_at: parsed.hidden ? null : '2026-12-10 23:45:00',
                },
              },
            }),
          );
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/projects/1/agents') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                type: 'agents',
                id: '5',
                attributes: {
                  project_id: 1,
                  name: 'PM',
                  slug: 'pm',
                  provider: 'claude',
                  model: 'claude-opus-5',
                  agent_type: 'pm',
                  status: 'idle',
                  flags: '{}',
                },
              },
            ],
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/agent-questions/12/answer') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          const parsed = JSON.parse(body) as { choices: string[]; text: string };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: {
                id: '12',
                attributes: {
                  agent_id: 5,
                  project_id: 1,
                  kind: 'question',
                  question: 'Proceed?',
                  options: [],
                  multi_select: false,
                  status: 'answered',
                  answer: parsed.choices[0] ?? parsed.text,
                },
              },
            }),
          );
        });
        return;
      }

      if (req.method === 'DELETE' && url.pathname === '/api/tasks/99') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method === 'DELETE' && url.pathname === '/api/agents/42') {
        deletedAgentIds.push(42);
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/projects/1/commands') {
        const worktree = url.searchParams.get('worktree');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                type: 'commands',
                id: '10',
                attributes: {
                  project_id: 1,
                  label: 'Run Tests',
                  command: 'npm test',
                  description: 'Run test suite',
                  category: 'Test',
                  shortcut: 'Cmd+T',
                  kind: 'run',
                  run: worktree
                    ? {
                        id: 'run-wt',
                        command_id: 10,
                        label: 'Run Tests',
                        command: 'npm test',
                        worktree,
                        status: 'running',
                        exit_code: null,
                        started_at: '2026-12-10T21:00:00Z',
                        ended_at: null,
                        duration_ms: null,
                        timeout_seconds: null,
                      }
                    : null,
                },
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    assert(address && typeof address === 'object');
    baseUrl = `http://127.0.0.1:${address.port}`;
    client = new KeeraClient(baseUrl);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('paginates /api/projects until a short page is returned', async () => {
    const visibleProjects = await client.listProjects();
    assert.equal(visibleProjects.length, 11);
    assert.equal(visibleProjects[0].slug, 'project-1');
    assert.equal(visibleProjects[10].slug, 'project-11');

    const allProjects = await client.listProjects({ includeHidden: true });
    assert.equal(allProjects.length, 12);
    assert.equal(allProjects[11].slug, 'hidden-project-12');

    const merged = mergeProjectVisibility(visibleProjects, allProjects);
    assert.equal(merged[10].hidden, false);
    assert.equal(merged[11].hidden, true);
  });

  it('hides and unhides projects via PATCH /api/projects/:id/visibility', async () => {
    await client.setProjectVisibility(11, true);
    await client.setProjectVisibility(11, false);
    assert.deepEqual(visibilityUpdates, [
      { projectId: 11, hidden: true },
      { projectId: 11, hidden: false },
    ]);
  });

  it('lists and normalizes project agents', async () => {
    const agents = await client.listAgents(1);
    assert.equal(agents.length, 1);
    assert.equal(agents[0].id, 5);
    assert.equal(agents[0].name, 'PM');
  });

  it('submits inbox question answers', async () => {
    const answered = await client.answerQuestion(12, ['Yes'], '');
    assert.equal(answered.status, 'answered');
    assert.equal(answered.answer, 'Yes');
  });

  it('handles 204 No Content on DELETE', async () => {
    await assert.doesNotReject(() => client.deleteTask(99));
  });

  it('deletes an agent via DELETE /api/agents/:id and surfaces errors', async () => {
    await assert.doesNotReject(() => client.deleteAgent(42));
    assert.deepEqual(deletedAgentIds, [42]);

    await assert.rejects(
      () => client.deleteAgent(999),
      (err: unknown) =>
        err instanceof KeeraApiError && err.status === 404 && err.message === 'Not found',
    );
  });

  it('throws KeeraApiError with server error message on 404', async () => {
    await assert.rejects(
      () => client.listAgents(999),
      (err: unknown) =>
        err instanceof KeeraApiError && err.status === 404 && err.message === 'Not found',
    );
  });

  it('lists and normalizes project commands with optional worktree parameter', async () => {
    const commands = await client.listCommands(1);
    assert.equal(commands.length, 1);
    assert.equal(commands[0].id, 10);
    assert.equal(commands[0].label, 'Run Tests');
    assert.equal(commands[0].command, 'npm test');
    assert.equal(commands[0].run, null);

    const worktreeCommands = await client.listCommands(1, '/tmp/project-1/.claude/worktrees/agent-5');
    assert.equal(worktreeCommands.length, 1);
    assert.equal(worktreeCommands[0].run?.worktree, '/tmp/project-1/.claude/worktrees/agent-5');
    assert.equal(worktreeCommands[0].run?.status, 'running');

    await assert.rejects(
      () => client.listCommands(999),
      (err: unknown) =>
        err instanceof KeeraApiError && err.status === 404 && err.message === 'Not found',
    );
  });
});

describe('agentFolder', () => {
  const makeWorktree = (overrides: Partial<KeeraWorktree>): KeeraWorktree => ({
    path: '/workspace/repo',
    branch: 'main',
    head: 'abc123',
    detached: false,
    is_main: false,
    is_current: false,
    locked: false,
    prunable: false,
    agent_id: null,
    agent_name: null,
    ...overrides,
  });

  it('normalizes agent worktree metadata fields', () => {
    const agent = normalizeAgent({
      type: 'agents',
      id: '42',
      attributes: {
        project_id: 1,
        name: 'Extension Engineer',
        slug: 'extension-engineer',
        use_worktree: 1,
        worktree_branch: 'worktree-agent-42',
        working_directory: '/tmp/custom-dir',
      },
    });

    assert.equal(agent.use_worktree, true);
    assert.equal(agent.worktree_branch, 'worktree-agent-42');
    assert.equal(agent.working_directory, '/tmp/custom-dir');
  });

  it('resolves the worktree path matched by agent_id over the project path', () => {
    const result = resolveAgentDirectory({
      agent: { id: 42, use_worktree: true, worktree_branch: 'worktree-agent-42', working_directory: null },
      project: { path: '/workspace/repo' },
      worktrees: [
        makeWorktree({ path: '/workspace/repo', branch: 'main', is_main: true, agent_id: null }),
        makeWorktree({
          path: '/workspace/repo/.claude/worktrees/agent-42',
          branch: 'worktree-agent-42',
          agent_id: 42,
        }),
      ],
    });

    assert.deepEqual(result, {
      path: path.resolve('/workspace/repo/.claude/worktrees/agent-42'),
      source: 'worktree',
    });
  });

  it('resolves the worktree path matched by worktree_branch when agent_id is missing', () => {
    const result = resolveAgentDirectory({
      agent: { id: 42, use_worktree: true, worktree_branch: 'feat/double-click', working_directory: null },
      project: { path: '/workspace/repo' },
      worktrees: [
        makeWorktree({ path: '/workspace/repo', branch: 'feat/double-click', is_main: true, agent_id: null }),
        makeWorktree({
          path: '/workspace/repo/.worktrees/double-click',
          branch: 'feat/double-click',
          is_main: false,
          agent_id: null,
        }),
      ],
    });

    assert.deepEqual(result, {
      path: path.resolve('/workspace/repo/.worktrees/double-click'),
      source: 'worktree',
    });
  });

  it('uses agent working_directory when no worktree entry matches', () => {
    const result = resolveAgentDirectory({
      agent: { id: 42, use_worktree: false, worktree_branch: null, working_directory: '~/work/custom' },
      project: { path: '/workspace/repo' },
      worktrees: [],
      homeDir: '/Users/tester',
    });

    assert.deepEqual(result, {
      path: path.resolve('/Users/tester/work/custom'),
      source: 'working_directory',
    });
  });

  it('resolves conventional .claude/worktrees/agent-<id> when use_worktree is true and directory exists', () => {
    const expected = path.join(path.resolve('/workspace/repo'), '.claude', 'worktrees', 'agent-77');
    const result = resolveAgentDirectory({
      agent: { id: 77, use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      worktrees: [],
      isDirectory: (candidate) => candidate === expected,
    });

    assert.deepEqual(result, {
      path: expected,
      source: 'worktree',
    });
  });

  it('falls back to project path when agent is not on a worktree', () => {
    const result = resolveAgentDirectory({
      agent: { id: 10, use_worktree: false, worktree_branch: null, working_directory: null },
      project: { path: '~/projects/keera' },
      worktrees: [
        makeWorktree({ path: '/workspace/repo/.claude/worktrees/agent-99', agent_id: 99 }),
      ],
      homeDir: '/Users/tester',
    });

    assert.deepEqual(result, {
      path: path.resolve('/Users/tester/projects/keera'),
      source: 'project',
    });
  });

  it('returns null when neither worktree nor project path exists', () => {
    const result = resolveAgentDirectory({
      agent: { id: 10, use_worktree: false, worktree_branch: null, working_directory: null },
      project: { path: '   ' },
      worktrees: [],
    });

    assert.equal(result, null);
  });

  it('opens the worktree directory when valid on disk', async () => {
    const opened: string[] = [];
    const errors: string[] = [];
    const worktreePath = path.resolve('/workspace/repo/.claude/worktrees/agent-42');

    const ok = await openAgentDirectory({
      agent: { id: 42, name: 'Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: async () => [makeWorktree({ path: worktreePath, agent_id: 42 })],
      isDirectory: (p) => p === worktreePath,
      openFolder: (p) => {
        opened.push(p);
      },
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.equal(ok, true);
    assert.deepEqual(opened, [worktreePath]);
    assert.deepEqual(errors, []);
  });

  it('falls back to project directory when worktree lookup fails', async () => {
    const opened: string[] = [];
    const errors: string[] = [];
    const projectPath = path.resolve('/workspace/repo');

    const ok = await openAgentDirectory({
      agent: { id: 10, name: 'PM', use_worktree: false, worktree_branch: null, working_directory: null },
      project: { path: projectPath },
      getWorktrees: async () => {
        throw new Error('server unavailable');
      },
      isDirectory: (p) => p === projectPath,
      openFolder: (p) => {
        opened.push(p);
      },
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.equal(ok, true);
    assert.deepEqual(opened, [projectPath]);
    assert.deepEqual(errors, []);
  });

  it('reports a clear error when no path is available or path is missing on disk', async () => {
    const opened: string[] = [];
    const errors: string[] = [];

    const noPathOk = await openAgentDirectory({
      agent: { id: 10, name: 'Orphan', use_worktree: false, worktree_branch: null, working_directory: null },
      project: null,
      getWorktrees: async () => [],
      isDirectory: () => false,
      openFolder: (p) => {
        opened.push(p);
      },
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.equal(noPathOk, false);
    assert.deepEqual(opened, []);
    assert.match(errors[0], /No directory path is available for agent "Orphan"/);

    const missingOk = await openAgentDirectory({
      agent: { id: 42, name: 'Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: async () => [makeWorktree({ path: '/missing/worktree', agent_id: 42 })],
      isDirectory: () => false,
      openFolder: (p) => {
        opened.push(p);
      },
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.equal(missingOk, false);
    assert.deepEqual(opened, []);
    assert.match(errors[1], /Worktree directory does not exist on disk/);
  });

  it('distinguishes single-click and double-click per agent without regressions', async () => {
    let clock = 1000;
    const events: string[] = [];

    const handler = new AgentClickHandler<{ agent: { id: number; name: string } }>({
      doubleClickWindowMs: 400,
      now: () => clock,
      onSingleClick: (target) => {
        events.push(`single:${target.agent.id}`);
      },
      onDoubleClick: (target) => {
        events.push(`double:${target.agent.id}`);
      },
    });

    const agentA = { agent: { id: 1, name: 'A' } };
    const agentB = { agent: { id: 2, name: 'B' } };

    assert.equal(await handler.handleClick(agentA), 'single');
    clock += 200;
    assert.equal(await handler.handleClick(agentA), 'double');
    clock += 100;
    assert.equal(await handler.handleClick(agentA), 'single');
    clock += 150;
    assert.equal(await handler.handleClick(agentB), 'single');
    clock += 500;
    assert.equal(await handler.handleClick(agentB), 'single');

    assert.deepEqual(events, [
      'single:1',
      'double:1',
      'single:1',
      'single:2',
      'single:2',
    ]);
  });
});

describe('agentFiles', () => {
  it('lists directories before files, sorted naturally and filtering ignored entries', async () => {
    const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'keera-agent-files-'));
    try {
      await fs.promises.mkdir(path.join(tmpRoot, '.git'));
      await fs.promises.mkdir(path.join(tmpRoot, 'src'));
      await fs.promises.mkdir(path.join(tmpRoot, 'Docs'));
      await fs.promises.mkdir(path.join(tmpRoot, 'node_modules'));
      await fs.promises.writeFile(path.join(tmpRoot, '.DS_Store'), '');
      await fs.promises.writeFile(path.join(tmpRoot, '.env'), 'PORT=4545\n');
      await fs.promises.writeFile(path.join(tmpRoot, 'README.md'), '# hello\n');
      await fs.promises.writeFile(path.join(tmpRoot, 'file10.ts'), '');
      await fs.promises.writeFile(path.join(tmpRoot, 'file2.ts'), '');

      const entries = await listDirectoryEntries(tmpRoot);
      assert.deepEqual(
        entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory })),
        [
          { name: 'Docs', isDirectory: true },
          { name: 'node_modules', isDirectory: true },
          { name: 'src', isDirectory: true },
          { name: '.env', isDirectory: false },
          { name: 'file2.ts', isDirectory: false },
          { name: 'file10.ts', isDirectory: false },
          { name: 'README.md', isDirectory: false },
        ],
      );
      assert.equal(entries[0].path, path.join(tmpRoot, 'Docs'));
    } finally {
      await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('handles directory symlinks, broken symlinks, and empty directories cleanly', async () => {
    const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'keera-agent-symlinks-'));
    try {
      const targetDir = path.join(tmpRoot, 'real-dir');
      await fs.promises.mkdir(targetDir);
      await fs.promises.symlink(targetDir, path.join(tmpRoot, 'link-dir'));
      await fs.promises.symlink(path.join(tmpRoot, 'does-not-exist'), path.join(tmpRoot, 'broken-link'));

      const entries = await listDirectoryEntries(tmpRoot);
      assert.deepEqual(
        entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory })),
        [
          { name: 'link-dir', isDirectory: true },
          { name: 'real-dir', isDirectory: true },
          { name: 'broken-link', isDirectory: false },
        ],
      );

      const emptyEntries = await listDirectoryEntries(targetDir);
      assert.deepEqual(emptyEntries, []);
    } finally {
      await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('resolves valid agent directories and reports missing directories', async () => {
    const validPath = path.resolve('/workspace/repo/.claude/worktrees/agent-42');
    const okResult = await resolveValidAgentDirectory({
      agent: { id: 42, name: 'Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: () => [
        {
          path: validPath,
          branch: 'worktree-agent-42',
          head: 'abc',
          detached: false,
          is_main: false,
          is_current: false,
          locked: false,
          prunable: false,
          agent_id: 42,
          agent_name: 'Engineer',
        },
      ],
      isDirectory: (candidate) => candidate === validPath,
    });
    assert.deepEqual(okResult, { ok: true, path: validPath, source: 'worktree' });

    const missingResult = await resolveValidAgentDirectory({
      agent: { id: 42, name: 'Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: () => [],
      isDirectory: () => false,
    });
    assert.equal(missingResult.ok, false);
    if (!missingResult.ok) {
      assert.match(missingResult.error, /Project directory does not exist on disk/);
    }
  });

  it('cancels cleanly, deletes and refreshes on confirmation, and surfaces API errors', async () => {
    const deleted: number[] = [];
    let refreshed = 0;
    const errors: Array<{ prefix: string; error: unknown }> = [];

    const cancelled = await confirmAndDeleteAgent({
      agent: { id: 7, name: 'Backend' },
      project: { name: 'Keera' },
      confirm: async (msg) => {
        assert.equal(msg, 'Delete agent "Backend" from Keera?');
        return false;
      },
      deleteAgent: async (id) => {
        deleted.push(id);
      },
      refresh: async () => {
        refreshed += 1;
      },
      showError: (prefix, error) => {
        errors.push({ prefix, error });
      },
    });
    assert.equal(cancelled, false);
    assert.deepEqual(deleted, []);
    assert.equal(refreshed, 0);
    assert.deepEqual(errors, []);

    const confirmed = await confirmAndDeleteAgent({
      agent: { id: 7, name: 'Backend' },
      project: { name: 'Keera' },
      confirm: async () => true,
      deleteAgent: async (id) => {
        deleted.push(id);
      },
      refresh: async () => {
        refreshed += 1;
      },
      showError: (prefix, error) => {
        errors.push({ prefix, error });
      },
    });
    assert.equal(confirmed, true);
    assert.deepEqual(deleted, [7]);
    assert.equal(refreshed, 1);
    assert.deepEqual(errors, []);

    const apiError = new KeeraApiError('Agent not found', 404);
    const failed = await confirmAndDeleteAgent({
      agent: { id: 8, name: 'Ghost' },
      project: { name: 'Keera' },
      confirm: async () => true,
      deleteAgent: async () => {
        throw apiError;
      },
      refresh: async () => {
        refreshed += 1;
      },
      showError: (prefix, error) => {
        errors.push({ prefix, error });
      },
    });
    assert.equal(failed, false);
    assert.equal(refreshed, 1);
    assert.deepEqual(errors, [{ prefix: 'Failed to delete agent', error: apiError }]);
  });

  it('registers inline open-folder and delete actions on keeraAgent without terminal or browse-files buttons', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; icon?: string }>;
        menus: {
          'view/item/context': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    const commandsById = new Map(manifest.contributes.commands.map((c) => [c.command, c]));
    assert.equal(commandsById.has('keera.browseAgentFiles'), false);
    assert.equal(commandsById.get('keera.openAgentFolder')?.icon, '$(folder-opened)');
    assert.equal(commandsById.get('keera.deleteAgent')?.icon, '$(trash)');

    const inlineAgentMenus = manifest.contributes.menus['view/item/context']
      .filter(
        (entry) =>
          entry.when === 'view == keera.agentsView && viewItem == keeraAgent' &&
          entry.group.startsWith('inline'),
      )
      .map((entry) => entry.command);

    assert.ok(!inlineAgentMenus.includes('keera.browseAgentFiles'));
    assert.ok(!inlineAgentMenus.includes('keera.openAgentTerminal'));
    assert.ok(inlineAgentMenus.includes('keera.openAgentFolder'));
    assert.ok(inlineAgentMenus.includes('keera.deleteAgent'));
  });
});

describe('engineeringManager', () => {
  it('builds item descriptors for ready, open, and offline states', () => {
    const ready = buildEngineeringManagerItem({ connected: true, activeSession: false });
    assert.equal(ready.label, 'Open Engineering Manager');
    assert.equal(ready.description, 'ready');
    assert.equal(ready.tooltip, 'Open the Engineering Manager panel');
    assert.equal(ready.icon, 'organization');
    assert.equal(ready.contextValue, ENGINEERING_MANAGER_CONTEXT_VALUE);
    assert.equal(ready.command, OPEN_ENGINEERING_MANAGER_COMMAND);

    const open = buildEngineeringManagerItem({ connected: true, activeSession: true });
    assert.equal(open.description, 'open');
    assert.equal(open.tooltip, 'Focus the Engineering Manager panel');
    assert.equal(open.command, OPEN_ENGINEERING_MANAGER_COMMAND);

    const offline = buildEngineeringManagerItem({ connected: false });
    assert.equal(offline.description, 'offline');
    assert.equal(offline.tooltip, 'Open Engineering Manager panel (Keera server offline)');
    assert.equal(offline.command, OPEN_ENGINEERING_MANAGER_COMMAND);

    const offlineWithError = buildEngineeringManagerItem({
      connected: false,
      lastError: 'ECONNREFUSED',
    });
    assert.equal(offlineWithError.description, 'offline');
    assert.equal(offlineWithError.tooltip, 'Open Engineering Manager panel (ECONNREFUSED)');
    assert.equal(offlineWithError.command, OPEN_ENGINEERING_MANAGER_COMMAND);
  });

  it('registers Engineering Manager view above Projects & Agents and wires open actions in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        views: {
          keera: Array<{ id: string; name: string }>;
        };
        commands: Array<{ command: string; icon?: string }>;
        menus: {
          'view/title': Array<{ command: string; when: string; group: string }>;
          'view/item/context': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    const keeraViews = manifest.contributes.views.keera;
    const emIndex = keeraViews.findIndex((view) => view.id === ENGINEERING_MANAGER_VIEW_ID);
    const agentsIndex = keeraViews.findIndex((view) => view.id === 'keera.agentsView');

    assert.notEqual(emIndex, -1);
    assert.notEqual(agentsIndex, -1);
    assert.ok(emIndex < agentsIndex, 'Engineering Manager view must appear above Projects & Agents');
    assert.equal(keeraViews[emIndex].name, 'Engineering Manager');

    const titleActions = manifest.contributes.menus['view/title'].filter(
      (entry) => entry.when === `view == ${ENGINEERING_MANAGER_VIEW_ID}`,
    );
    assert.ok(
      titleActions.some((entry) => entry.command === OPEN_ENGINEERING_MANAGER_COMMAND),
      'Engineering Manager view title must expose openEngineeringManager',
    );

    const itemActions = manifest.contributes.menus['view/item/context'].filter(
      (entry) =>
        entry.when ===
        `view == ${ENGINEERING_MANAGER_VIEW_ID} && viewItem == ${ENGINEERING_MANAGER_CONTEXT_VALUE}`,
    );
    assert.ok(
      itemActions.some(
        (entry) =>
          entry.command === OPEN_ENGINEERING_MANAGER_COMMAND && entry.group.startsWith('inline'),
      ),
      'Engineering Manager item must expose inline openEngineeringManager action',
    );
  });
});

describe('agentWorkspace', () => {
  const makeWorktree = (overrides: Partial<KeeraWorktree>): KeeraWorktree => ({
    path: '/workspace/repo',
    branch: 'main',
    head: 'abc123',
    detached: false,
    is_main: false,
    is_current: false,
    locked: false,
    prunable: false,
    agent_id: null,
    agent_name: null,
    ...overrides,
  });

  it('detects when the target path is already the sole open workspace folder', () => {
    const target = path.resolve('/workspace/repo/.claude/worktrees/agent-42');
    assert.equal(isAlreadyActiveSingleFolderWorkspace(target, [target], 'darwin'), true);
    assert.equal(isAlreadyActiveSingleFolderWorkspace(target, [`${target}/`], 'darwin'), true);
    assert.equal(isAlreadyActiveSingleFolderWorkspace(target, [], 'darwin'), false);
    assert.equal(
      isAlreadyActiveSingleFolderWorkspace(target, [target, '/workspace/other'], 'darwin'),
      false,
    );
    assert.equal(
      isAlreadyActiveSingleFolderWorkspace('/Workspace/Repo', ['/workspace/repo'], 'win32'),
      true,
    );
    assert.equal(
      isAlreadyActiveSingleFolderWorkspace('/Workspace/Repo', ['/workspace/repo'], 'linux'),
      false,
    );
  });

  it('switches the current window to the resolved agent worktree directory', async () => {
    const opened: string[] = [];
    const infos: string[] = [];
    const errors: string[] = [];
    const worktreePath = path.resolve('/workspace/repo/.claude/worktrees/agent-42');

    const result = await switchCurrentWorkspaceToAgent({
      agent: { id: 42, name: 'POC Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: async () => [makeWorktree({ path: worktreePath, agent_id: 42 })],
      getCurrentWorkspaceFolders: () => [path.resolve('/workspace/repo')],
      isDirectory: (p) => p === worktreePath,
      openFolderInCurrentWindow: async (dirPath) => {
        opened.push(dirPath);
      },
      showInfo: (msg) => {
        infos.push(msg);
      },
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.deepEqual(result, { status: 'switched', path: worktreePath, source: 'worktree' });
    assert.deepEqual(opened, [worktreePath]);
    assert.deepEqual(infos, []);
    assert.deepEqual(errors, []);
  });

  it('avoids reloading when the current single-folder window is already in the agent directory', async () => {
    const opened: string[] = [];
    const infos: string[] = [];
    const errors: string[] = [];
    const worktreePath = path.resolve('/workspace/repo/.claude/worktrees/agent-42');

    const result = await switchCurrentWorkspaceToAgent({
      agent: { id: 42, name: 'POC Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: async () => [makeWorktree({ path: worktreePath, agent_id: 42 })],
      getCurrentWorkspaceFolders: () => [worktreePath],
      isDirectory: (p) => p === worktreePath,
      openFolderInCurrentWindow: async (dirPath) => {
        opened.push(dirPath);
      },
      showInfo: (msg) => {
        infos.push(msg);
      },
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.deepEqual(result, { status: 'already_open', path: worktreePath, source: 'worktree' });
    assert.deepEqual(opened, []);
    assert.equal(infos.length, 1);
    assert.match(infos[0], /already open in "POC Engineer"/);
    assert.deepEqual(errors, []);
  });

  it('still switches when currently in a multi-root workspace containing the agent directory', async () => {
    const opened: string[] = [];
    const worktreePath = path.resolve('/workspace/repo/.claude/worktrees/agent-42');

    const result = await switchCurrentWorkspaceToAgent({
      agent: { id: 42, name: 'POC Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: async () => [makeWorktree({ path: worktreePath, agent_id: 42 })],
      getCurrentWorkspaceFolders: () => [worktreePath, path.resolve('/workspace/repo')],
      isDirectory: (p) => p === worktreePath,
      openFolderInCurrentWindow: async (dirPath) => {
        opened.push(dirPath);
      },
      showInfo: () => {},
      showError: () => {},
    });

    assert.deepEqual(result, { status: 'switched', path: worktreePath, source: 'worktree' });
    assert.deepEqual(opened, [worktreePath]);
  });

  it('handles missing agent path and switch failures gracefully', async () => {
    const errors: string[] = [];

    const missingResult = await switchCurrentWorkspaceToAgent({
      agent: { id: 10, name: 'Orphan', use_worktree: false, worktree_branch: null, working_directory: null },
      project: null,
      getWorktrees: async () => [],
      getCurrentWorkspaceFolders: () => [],
      isDirectory: () => false,
      openFolderInCurrentWindow: async () => {
        assert.fail('should not open folder when path is missing');
      },
      showInfo: () => {},
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.equal(missingResult.status, 'failed');
    assert.match(errors[0], /No directory path is available for agent "Orphan"/);

    const worktreePath = path.resolve('/workspace/repo/.claude/worktrees/agent-42');
    const failedSwitch = await switchCurrentWorkspaceToAgent({
      agent: { id: 42, name: 'POC Engineer', use_worktree: true, worktree_branch: null, working_directory: null },
      project: { path: '/workspace/repo' },
      getWorktrees: async () => [makeWorktree({ path: worktreePath, agent_id: 42 })],
      getCurrentWorkspaceFolders: () => [path.resolve('/workspace/repo')],
      isDirectory: (p) => p === worktreePath,
      openFolderInCurrentWindow: async () => {
        throw new Error('window refused folder switch');
      },
      showInfo: () => {},
      showError: (msg) => {
        errors.push(msg);
      },
    });

    assert.equal(failedSwitch.status, 'failed');
    assert.match(
      errors[1],
      /Failed to switch workspace to "POC Engineer": window refused folder switch/,
    );
  });

  it('registers switchAgentWorkspace inline and context actions in package.json with same-window options', () => {
    assert.deepEqual(OPEN_FOLDER_SAME_WINDOW_OPTIONS, {
      forceNewWindow: false,
      forceReuseWindow: true,
    });

    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; title: string; icon?: string }>;
        menus: {
          'view/item/context': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    const command = manifest.contributes.commands.find(
      (c) => c.command === SWITCH_AGENT_WORKSPACE_COMMAND,
    );
    assert.ok(command, 'package.json must declare keera.switchAgentWorkspace command');
    assert.equal(command.icon, '$(arrow-swap)');

    const agentMenus = manifest.contributes.menus['view/item/context'].filter(
      (entry) => entry.when === 'view == keera.agentsView && viewItem == keeraAgent',
    );
    assert.ok(
      agentMenus.some(
        (entry) =>
          entry.command === SWITCH_AGENT_WORKSPACE_COMMAND && entry.group.startsWith('inline'),
      ),
      'keeraAgent must expose inline switchAgentWorkspace action',
    );
    assert.ok(
      agentMenus.some(
        (entry) =>
          entry.command === SWITCH_AGENT_WORKSPACE_COMMAND && entry.group.startsWith('1_manage'),
      ),
      'keeraAgent must expose context-menu switchAgentWorkspace action',
    );
  });
});

describe('agentGitChanges', () => {
  it('parses git status --porcelain=v1 -z output including renames, spaces, and untracked files', () => {
    const raw = [
      ' M src/extension.ts',
      'MM src/views/agentsView.ts',
      'A  src/new file.ts',
      'D  src/deleted.ts',
      'R  src/renamed.ts\0src/original.ts',
      '?? untracked/notes.md',
      'UU conflict.ts',
      '!! ignored.log',
      '',
    ].join('\0');

    const changes = parseGitStatusPorcelainZ(raw);
    assert.equal(changes.length, 7);

    assert.deepEqual(
      changes.map((c) => ({
        path: c.path,
        originalPath: c.originalPath,
        kind: c.kind,
      })),
      [
        { path: 'src/extension.ts', originalPath: undefined, kind: 'modified' },
        { path: 'src/views/agentsView.ts', originalPath: undefined, kind: 'modified' },
        { path: 'src/new file.ts', originalPath: undefined, kind: 'added' },
        { path: 'src/deleted.ts', originalPath: undefined, kind: 'deleted' },
        { path: 'src/renamed.ts', originalPath: 'src/original.ts', kind: 'renamed' },
        { path: 'untracked/notes.md', originalPath: undefined, kind: 'untracked' },
        { path: 'conflict.ts', originalPath: undefined, kind: 'unmerged' },
      ],
    );

    assert.equal(formatGitChangeStatusLabel(changes[0]), 'Modified');
    assert.equal(formatGitChangeStatusLabel(changes[2]), 'Added');
    assert.equal(formatGitChangeStatusLabel(changes[4]), 'Renamed · from src/original.ts');
    assert.equal(formatGitChangeStatusLabel(changes[5]), 'Untracked');
    assert.equal(iconForGitChangeKind('added'), 'diff-added');
    assert.equal(iconForGitChangeKind('deleted'), 'diff-removed');
    assert.equal(iconForGitChangeKind('renamed'), 'diff-renamed');
    assert.equal(iconForGitChangeKind('untracked'), 'file-add');
    assert.equal(iconForGitChangeKind('modified'), 'diff-modified');
  });

  it('parses git diff --name-status -z and untracked -z outputs', () => {
    const raw = [
      'A',
      'src/agentGitChanges.ts',
      'M',
      'src/extension.ts',
      'D',
      'src/obsolete.ts',
      'R100',
      'src/old.ts',
      'src/new.ts',
      '',
    ].join('\0');

    const changes = parseGitNameStatusZ(raw, 'abc1234', 'dev');
    assert.deepEqual(
      changes.map((c) => ({
        path: c.path,
        originalPath: c.originalPath,
        kind: c.kind,
        baseRef: c.baseRef,
        baseLabel: c.baseLabel,
      })),
      [
        { path: 'src/agentGitChanges.ts', originalPath: undefined, kind: 'added', baseRef: 'abc1234', baseLabel: 'dev' },
        { path: 'src/extension.ts', originalPath: undefined, kind: 'modified', baseRef: 'abc1234', baseLabel: 'dev' },
        { path: 'src/obsolete.ts', originalPath: undefined, kind: 'deleted', baseRef: 'abc1234', baseLabel: 'dev' },
        { path: 'src/new.ts', originalPath: 'src/old.ts', kind: 'renamed', baseRef: 'abc1234', baseLabel: 'dev' },
      ],
    );
    assert.equal(formatGitChangeStatusLabel(changes[0]), 'Added · vs dev');
    assert.equal(formatGitChangeStatusLabel(changes[3]), 'Renamed · vs dev · from src/old.ts');

    const untracked = parseGitUntrackedZ('notes.md\0dir/extra file.ts\0', 'abc1234', 'dev');
    assert.deepEqual(untracked, [
      { path: 'notes.md', kind: 'untracked', baseRef: 'abc1234', baseLabel: 'dev' },
      { path: 'dir/extra file.ts', kind: 'untracked', baseRef: 'abc1234', baseLabel: 'dev' },
    ]);
    assert.equal(formatGitChangeStatusLabel(untracked[0]), 'Untracked');
  });

  it('encodes and parses keera-git virtual document URI queries', () => {
    const query = buildGitContentUriQuery({
      repoRoot: '/workspace/my repo',
      ref: 'HEAD',
      filePath: 'src/my file.ts',
    });
    assert.deepEqual(parseGitContentUriQuery(query), {
      repoRoot: '/workspace/my repo',
      ref: 'HEAD',
      filePath: 'src/my file.ts',
      empty: false,
    });

    const emptyQuery = buildGitContentUriQuery({
      repoRoot: '/workspace/repo',
      ref: 'HEAD',
      filePath: 'src/new.ts',
      empty: true,
    });
    assert.deepEqual(parseGitContentUriQuery(emptyQuery), {
      repoRoot: '/workspace/repo',
      ref: 'HEAD',
      filePath: 'src/new.ts',
      empty: true,
    });

    assert.equal(parseGitContentUriQuery(''), null);
  });

  it('builds unified diff descriptors comparing merge-base against the agent worktree', () => {
    const repoRoot = '/workspace/repo/.claude/worktrees/agent-1';
    const baseRef = 'deadbeef1234';

    const untracked = buildDiffDescriptor(
      { path: 'notes.md', kind: 'untracked', baseRef, baseLabel: 'main' },
      repoRoot,
      'Engineer',
    );
    assert.deepEqual(untracked, {
      labelAbsPath: path.join(repoRoot, 'notes.md'),
      left: { type: 'git', repoRoot, ref: baseRef, filePath: 'notes.md', empty: true },
      right: { type: 'file', absPath: path.join(repoRoot, 'notes.md') },
      title: 'notes.md (Added — Engineer)',
    });

    const added = buildDiffDescriptor(
      { path: 'src/feature.ts', kind: 'added', baseRef, baseLabel: 'dev' },
      repoRoot,
      'Engineer',
    );
    assert.deepEqual(added, {
      labelAbsPath: path.join(repoRoot, 'src/feature.ts'),
      left: { type: 'git', repoRoot, ref: baseRef, filePath: 'src/feature.ts', empty: true },
      right: { type: 'file', absPath: path.join(repoRoot, 'src/feature.ts') },
      title: 'feature.ts (Added — Engineer)',
    });

    const modified = buildDiffDescriptor(
      { path: 'src/app.ts', kind: 'modified', baseRef, baseLabel: 'dev' },
      repoRoot,
      'Engineer',
    );
    assert.deepEqual(modified, {
      labelAbsPath: path.join(repoRoot, 'src/app.ts'),
      left: { type: 'git', repoRoot, ref: baseRef, filePath: 'src/app.ts', empty: false },
      right: { type: 'file', absPath: path.join(repoRoot, 'src/app.ts') },
      title: 'app.ts (dev ↔ Working Tree — Engineer)',
    });

    const deleted = buildDiffDescriptor(
      { path: 'src/old.ts', kind: 'deleted', baseRef, baseLabel: 'dev' },
      repoRoot,
      'Engineer',
    );
    assert.deepEqual(deleted, {
      labelAbsPath: path.join(repoRoot, 'src/old.ts'),
      left: { type: 'git', repoRoot, ref: baseRef, filePath: 'src/old.ts', empty: false },
      right: { type: 'git', repoRoot, ref: baseRef, filePath: 'src/old.ts', empty: true },
      title: 'old.ts (Deleted — Engineer)',
    });

    const renamed = buildDiffDescriptor(
      { path: 'src/newName.ts', originalPath: 'src/oldName.ts', kind: 'renamed', baseRef, baseLabel: 'dev' },
      repoRoot,
      'Engineer',
    );
    assert.deepEqual(renamed, {
      labelAbsPath: path.join(repoRoot, 'src/newName.ts'),
      left: { type: 'git', repoRoot, ref: baseRef, filePath: 'src/oldName.ts', empty: false },
      right: { type: 'file', absPath: path.join(repoRoot, 'src/newName.ts') },
      title: 'newName.ts (dev ↔ Working Tree — Engineer)',
    });

    assert.equal(
      buildMultiDiffTitle('Engineer', {
        ok: true,
        repoRoot,
        branch: 'feat/task-1',
        baseBranch: 'dev',
        baseCommit: baseRef,
        changes: [],
      }),
      'Git Changes — Engineer (dev ↔ feat/task-1)',
    );
    assert.equal(
      buildMultiDiffTitle('Engineer', {
        ok: true,
        repoRoot,
        branch: 'dev',
        baseBranch: 'dev',
        baseCommit: baseRef,
        changes: [],
      }),
      'Git Changes — Engineer (dev ↔ Working Tree)',
    );
  });

  it('opens multi-file diff via vscode.changes and falls back cleanly to single diff or picker', async () => {
    const repoRoot = '/workspace/wt';
    const twoChanges: GitFileChange[] = [
      { path: 'a.ts', kind: 'modified', baseRef: 'abc123', baseLabel: 'main' },
      { path: 'b.ts', kind: 'untracked', baseRef: 'abc123', baseLabel: 'main' },
    ];
    const summary = {
      ok: true as const,
      repoRoot,
      branch: 'feat/x',
      baseBranch: 'main',
      baseCommit: 'abc123',
      changes: twoChanges,
    };

    const multiCalls: Array<{ title: string; entries: DiffEntryDescriptor[] }> = [];
    const singleCalls: DiffEntryDescriptor[] = [];
    const infos: string[] = [];
    const warnings: string[] = [];

    const multiResult = await presentAgentGitChanges({
      agentName: 'Engineer',
      summary,
      openMultiDiff: async (title, entries) => {
        multiCalls.push({ title, entries });
      },
      openSingleDiff: async (entry) => {
        singleCalls.push(entry);
      },
      pickChange: async () => undefined,
      showInfo: (msg) => infos.push(msg),
      showWarning: (msg) => warnings.push(msg),
    });

    assert.deepEqual(multiResult, { status: 'opened_multi_diff', count: 2 });
    assert.equal(multiCalls.length, 1);
    assert.equal(multiCalls[0].title, 'Git Changes — Engineer (main ↔ feat/x)');
    assert.equal(multiCalls[0].entries.length, 2);
    assert.equal(singleCalls.length, 0);

    const fallbackSingleResult = await presentAgentGitChanges({
      agentName: 'Engineer',
      summary: { ...summary, changes: [twoChanges[0]] },
      openMultiDiff: async () => {
        throw new Error('command vscode.changes not found');
      },
      openSingleDiff: async (entry) => {
        singleCalls.push(entry);
      },
      pickChange: async () => {
        throw new Error('picker should not be called for a single file');
      },
      showInfo: (msg) => infos.push(msg),
      showWarning: (msg) => warnings.push(msg),
    });

    assert.deepEqual(fallbackSingleResult, { status: 'opened_single_diff', count: 1 });
    assert.equal(singleCalls.length, 1);
    assert.equal(singleCalls[0].labelAbsPath, path.join(repoRoot, 'a.ts'));

    const fallbackPickerResult = await presentAgentGitChanges({
      agentName: 'Engineer',
      summary,
      openMultiDiff: async () => {
        throw new Error('command vscode.changes not found');
      },
      openSingleDiff: async (entry) => {
        singleCalls.push(entry);
      },
      pickChange: async (changes) => changes[1],
      showInfo: (msg) => infos.push(msg),
      showWarning: (msg) => warnings.push(msg),
    });

    assert.deepEqual(fallbackPickerResult, { status: 'opened_single_diff', count: 1 });
    assert.equal(singleCalls.length, 2);
    assert.equal(singleCalls[1].labelAbsPath, path.join(repoRoot, 'b.ts'));

    const emptyResult = await presentAgentGitChanges({
      agentName: 'Engineer',
      summary: { ...summary, changes: [] },
      openMultiDiff: async () => {},
      openSingleDiff: async () => {},
      pickChange: async () => undefined,
      showInfo: (msg) => infos.push(msg),
      showWarning: (msg) => warnings.push(msg),
    });
    assert.deepEqual(emptyResult, { status: 'empty' });
    assert.match(infos[0], /No git changes found for "Engineer" \(feat\/x\)/);

    const errorResult = await presentAgentGitChanges({
      agentName: 'Engineer',
      summary: { ok: false, error: 'Not a git repo' },
      openMultiDiff: async () => {},
      openSingleDiff: async () => {},
      pickChange: async () => undefined,
      showInfo: (msg) => infos.push(msg),
      showWarning: (msg) => warnings.push(msg),
    });
    assert.deepEqual(errorResult, { status: 'error' });
    assert.equal(warnings[0], 'Not a git repo');
  });

  it('rejects unsafe git refs when reading git file content', async () => {
    let called = false;
    const mockExec = async () => {
      called = true;
      return { stdout: 'secret', stderr: '' };
    };

    assert.equal(await readGitFileAtRef('/repo', '--help', 'README.md', mockExec), '');
    assert.equal(await readGitFileAtRef('/repo', 'HEAD --all', 'README.md', mockExec), '');
    assert.equal(called, false);
  });

  it('computes cumulative merge-base diff across worktree committed and uncommitted changes', async () => {
    const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'keera-git-changes-'));
    const nonGitDir = path.join(tmpRoot, 'not-a-repo');
    const repoDir = path.join(tmpRoot, 'repo');
    const worktreeDir = path.join(tmpRoot, 'agent-worktree');

    try {
      await fs.promises.mkdir(nonGitDir, { recursive: true });
      const nonGitResult = await inspectGitChanges(nonGitDir);
      assert.equal(nonGitResult.ok, false);
      if (!nonGitResult.ok) {
        assert.match(nonGitResult.error, /not a git repository/i);
      }

      await fs.promises.mkdir(repoDir, { recursive: true });
      await defaultExecGit(['init', '-b', 'dev'], repoDir);
      await defaultExecGit(['config', 'user.email', 'test@example.com'], repoDir);
      await defaultExecGit(['config', 'user.name', 'Test User'], repoDir);

      await fs.promises.writeFile(path.join(repoDir, 'base.txt'), 'line 1\n');
      await fs.promises.writeFile(path.join(repoDir, 'to-delete.txt'), 'remove me\n');
      await fs.promises.writeFile(path.join(repoDir, 'to-rename.txt'), 'rename me\n');
      await defaultExecGit(['add', '.'], repoDir);
      await defaultExecGit(['commit', '-m', 'initial commit on dev'], repoDir);

      const branchCreationSha = (await defaultExecGit(['rev-parse', 'HEAD'], repoDir)).stdout.trim();

      const cleanResult = await inspectGitChanges(repoDir, { workspaceDir: repoDir });
      assert.equal(cleanResult.ok, true);
      if (cleanResult.ok) {
        assert.equal(cleanResult.branch, 'dev');
        assert.equal(cleanResult.baseBranch, 'dev');
        assert.equal(cleanResult.baseCommit, branchCreationSha);
        assert.deepEqual(cleanResult.changes, []);
      }

      await defaultExecGit(['worktree', 'add', '-b', 'feat/agent-work', worktreeDir, 'dev'], repoDir);

      await fs.promises.writeFile(path.join(repoDir, 'workspace-only.txt'), 'later on dev\n');
      await defaultExecGit(['add', 'workspace-only.txt'], repoDir);
      await defaultExecGit(['commit', '-m', 'advance dev after worktree created'], repoDir);

      await fs.promises.writeFile(path.join(worktreeDir, 'committed.txt'), 'branch commit\n');
      await fs.promises.writeFile(path.join(worktreeDir, 'base.txt'), 'line 1\ncommitted edit\n');
      await defaultExecGit(['rm', 'to-delete.txt'], worktreeDir);
      await defaultExecGit(['mv', 'to-rename.txt', 'renamed.txt'], worktreeDir);
      await defaultExecGit(['add', 'committed.txt', 'base.txt'], worktreeDir);
      await defaultExecGit(['commit', '-m', 'agent branch changes'], worktreeDir);

      await fs.promises.writeFile(
        path.join(worktreeDir, 'base.txt'),
        'line 1\ncommitted edit\nuncommitted edit\n',
      );
      await fs.promises.writeFile(path.join(worktreeDir, 'staged-new.txt'), 'staged file\n');
      await defaultExecGit(['add', 'staged-new.txt'], worktreeDir);
      await fs.promises.writeFile(path.join(worktreeDir, 'untracked.txt'), 'hello\n');

      const cumulativeResult = await inspectGitChanges(worktreeDir, { workspaceDir: repoDir });
      assert.equal(cumulativeResult.ok, true);
      if (cumulativeResult.ok) {
        assert.equal(cumulativeResult.branch, 'feat/agent-work');
        assert.equal(cumulativeResult.baseBranch, 'dev');
        assert.equal(cumulativeResult.baseCommit, branchCreationSha);

        const byPath = new Map(cumulativeResult.changes.map((c) => [c.path, c]));
        assert.equal(byPath.has('workspace-only.txt'), false);
        assert.equal(byPath.get('base.txt')?.kind, 'modified');
        assert.equal(byPath.get('committed.txt')?.kind, 'added');
        assert.equal(byPath.get('staged-new.txt')?.kind, 'added');
        assert.equal(byPath.get('to-delete.txt')?.kind, 'deleted');
        assert.equal(byPath.get('renamed.txt')?.kind, 'renamed');
        assert.equal(byPath.get('renamed.txt')?.originalPath, 'to-rename.txt');
        assert.equal(byPath.get('untracked.txt')?.kind, 'untracked');
        assert.equal(cumulativeResult.changes.length, 6);

        const baseContent = await readGitFileAtRef(
          cumulativeResult.repoRoot,
          cumulativeResult.baseCommit ?? '',
          'base.txt',
        );
        assert.equal(baseContent, 'line 1\n');
      }

      await fs.promises.writeFile(path.join(repoDir, 'base.txt'), 'line 1\nsame-branch edit\n');
      await fs.promises.writeFile(path.join(repoDir, 'local-untracked.txt'), 'temp\n');
      const sameBranchResult = await inspectGitChanges(repoDir, { workspaceDir: repoDir });
      assert.equal(sameBranchResult.ok, true);
      if (sameBranchResult.ok) {
        assert.equal(sameBranchResult.branch, 'dev');
        assert.equal(sameBranchResult.baseBranch, 'dev');
        assert.deepEqual(
          sameBranchResult.changes.map((c) => ({ path: c.path, kind: c.kind })),
          [
            { path: 'base.txt', kind: 'modified' },
            { path: 'local-untracked.txt', kind: 'untracked' },
          ],
        );
      }
    } finally {
      await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('registers inline Git Changes action on keeraAgent in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; title: string; icon?: string }>;
        menus: {
          'view/item/context': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    const command = manifest.contributes.commands.find(
      (c) => c.command === VIEW_AGENT_GIT_CHANGES_COMMAND,
    );
    assert.ok(command, 'keera.viewAgentGitChanges command must be registered');
    assert.equal(command.title, 'Git Changes');
    assert.equal(command.icon, '$(git-compare)');

    const agentMenus = manifest.contributes.menus['view/item/context'].filter(
      (entry) => entry.when === 'view == keera.agentsView && viewItem == keeraAgent',
    );
    assert.ok(
      agentMenus.some(
        (entry) =>
          entry.command === VIEW_AGENT_GIT_CHANGES_COMMAND && entry.group.startsWith('inline'),
      ),
      'keeraAgent must expose inline Git Changes action',
    );
    assert.ok(
      agentMenus.some(
        (entry) =>
          entry.command === VIEW_AGENT_GIT_CHANGES_COMMAND && entry.group.startsWith('1_manage'),
      ),
      'keeraAgent context menu must expose Git Changes action',
    );
  });

  it('parses git log output with refs, parents, and root commits', () => {
    const raw =
      'aaaa1111\x1faaaa111\x1fbbbb2222 cccc3333\x1ffeat: add sidebar view\x1fAlice\x1f5 minutes ago\x1fHEAD -> feat/git-view, origin/feat/git-view\x1e\n' +
      'bbbb2222\x1fbbbb222\x1f\x1fInitial commit\x1fBob\x1f2 days ago\x1fmain\x1e\n';

    const commits = parseGitLogOutput(raw);
    assert.equal(commits.length, 2);
    assert.deepEqual(commits[0], {
      hash: 'aaaa1111',
      shortHash: 'aaaa111',
      parentHash: 'bbbb2222',
      subject: 'feat: add sidebar view',
      author: 'Alice',
      relativeDate: '5 minutes ago',
      refs: ['HEAD -> feat/git-view', 'origin/feat/git-view'],
    });
    assert.deepEqual(commits[1], {
      hash: 'bbbb2222',
      shortHash: 'bbbb222',
      parentHash: null,
      subject: 'Initial commit',
      author: 'Bob',
      relativeDate: '2 days ago',
      refs: ['main'],
    });
    assert.deepEqual(parseGitLogOutput(''), []);
  });

  it('formats view description, file parent paths, commit refs, and decorations', () => {
    assert.equal(formatAgentGitViewDescription('Engineer', 'feat/git-view'), 'Engineer · feat/git-view');
    assert.equal(formatAgentGitViewDescription('Engineer', null), 'Engineer');

    assert.equal(formatFileParentDir('src/views/agentGitChangesView.ts'), 'src/views');
    assert.equal(formatFileParentDir('package.json'), '');

    assert.deepEqual(
      formatCommitRefs(['HEAD -> feat/git-view', 'origin/feat/git-view', 'origin/HEAD', 'tag: v1']),
      ['feat/git-view', 'tag: v1'],
    );

    const commitWithRefs: GitCommitEntry = {
      hash: 'aaaa1111',
      shortHash: 'aaaa111',
      parentHash: 'bbbb2222',
      subject: 'feat: add sidebar view',
      author: 'Alice',
      relativeDate: '5 minutes ago',
      refs: ['HEAD -> feat/git-view', 'origin/feat/git-view'],
    };
    assert.equal(formatCommitDescription(commitWithRefs), '[feat/git-view] aaaa111 · 5 minutes ago');
    assert.equal(
      formatCommitDescription({ ...commitWithRefs, refs: [] }),
      'aaaa111 · 5 minutes ago',
    );

    assert.equal(getGitChangeDecorationSpec('modified').badge, 'M');
    assert.equal(getGitChangeDecorationSpec('added').badge, 'A');
    assert.equal(getGitChangeDecorationSpec('untracked').badge, 'U');
    assert.equal(getGitChangeDecorationSpec('deleted').badge, 'D');
    assert.equal(getGitChangeDecorationSpec('renamed').badge, 'R');

    const query = buildGitDecorationUriQuery('modified', 'changes');
    assert.equal(parseGitDecorationUriQuery(query), 'modified');
    assert.equal(parseGitDecorationUriQuery('kind=invalid'), null);
    assert.equal(parseGitDecorationUriQuery(''), null);
  });

  it('builds commit file diff descriptors for modified, added, deleted, renamed, and root commits', () => {
    const repoRoot = '/repo/worktree';
    const commit: GitCommitEntry = {
      hash: 'aaaa1111',
      shortHash: 'aaaa111',
      parentHash: 'bbbb2222',
      subject: 'feat: update files',
      author: 'Alice',
      relativeDate: '5 minutes ago',
      refs: [],
    };

    const modified = buildCommitFileDiffDescriptor(
      { path: 'src/app.ts', kind: 'modified' },
      commit,
      repoRoot,
    );
    assert.deepEqual(modified.left, {
      type: 'git',
      repoRoot,
      ref: 'bbbb2222',
      filePath: 'src/app.ts',
      empty: false,
    });
    assert.deepEqual(modified.right, {
      type: 'git',
      repoRoot,
      ref: 'aaaa1111',
      filePath: 'src/app.ts',
      empty: false,
    });
    assert.equal(modified.title, 'app.ts (aaaa111)');

    const renamed = buildCommitFileDiffDescriptor(
      { path: 'src/new.ts', originalPath: 'src/old.ts', kind: 'renamed' },
      commit,
      repoRoot,
    );
    assert.deepEqual(renamed.left, {
      type: 'git',
      repoRoot,
      ref: 'bbbb2222',
      filePath: 'src/old.ts',
      empty: false,
    });

    const deleted = buildCommitFileDiffDescriptor(
      { path: 'src/removed.ts', kind: 'deleted' },
      commit,
      repoRoot,
    );
    assert.deepEqual(deleted.right, {
      type: 'git',
      repoRoot,
      ref: 'aaaa1111',
      filePath: 'src/removed.ts',
      empty: true,
    });

    const rootCommit: GitCommitEntry = { ...commit, parentHash: null };
    const rootAdded = buildCommitFileDiffDescriptor(
      { path: 'README.md', kind: 'added' },
      rootCommit,
      repoRoot,
    );
    assert.deepEqual(rootAdded.left, {
      type: 'git',
      repoRoot,
      ref: 'aaaa1111',
      filePath: 'README.md',
      empty: true,
    });
  });

  it('inspects branch commits, commit files, and commits worktree changes safely', async () => {
    const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'keera-git-commits-'));
    try {
      const repoDir = path.join(tmpRoot, 'repo');
      const worktreeDir = path.join(tmpRoot, 'agent-wt');
      await fs.promises.mkdir(repoDir, { recursive: true });

      const git = (args: string[], cwd: string) => defaultExecGit(args, cwd);
      await git(['init', '-b', 'main'], repoDir);
      await git(['config', 'user.email', 'test@keera.dev'], repoDir);
      await git(['config', 'user.name', 'Keera Test'], repoDir);

      await fs.promises.writeFile(path.join(repoDir, 'base.txt'), 'line1\n', 'utf8');
      await git(['add', '.'], repoDir);
      await git(['commit', '-m', 'chore: initial commit'], repoDir);

      const mainHead = (await git(['rev-parse', 'HEAD'], repoDir)).stdout.trim();

      const sameBranchHistory = await inspectGitCommits(repoDir, mainHead, 'main');
      assert.equal(sameBranchHistory.scope, 'recent');
      assert.equal(sameBranchHistory.commits.length, 1);
      assert.equal(sameBranchHistory.commits[0].subject, 'chore: initial commit');

      await git(['worktree', 'add', '-b', 'feat/agent-branch', worktreeDir, 'main'], repoDir);

      const emptyMsgResult = await commitWorktreeChanges(worktreeDir, '   ');
      assert.equal(emptyMsgResult.ok, false);
      if (!emptyMsgResult.ok) {
        assert.equal(emptyMsgResult.reason, 'empty_message');
      }

      const cleanCommitResult = await commitWorktreeChanges(worktreeDir, 'feat: nothing here');
      assert.equal(cleanCommitResult.ok, false);
      if (!cleanCommitResult.ok) {
        assert.equal(cleanCommitResult.reason, 'nothing_to_commit');
      }

      await fs.promises.writeFile(path.join(worktreeDir, 'base.txt'), 'line1\nline2\n', 'utf8');
      await fs.promises.writeFile(path.join(worktreeDir, 'feature.ts'), 'export const x = 1;\n', 'utf8');

      const commitResult = await commitWorktreeChanges(worktreeDir, 'feat: add feature file');
      assert.equal(commitResult.ok, true);
      if (commitResult.ok) {
        assert.ok(commitResult.shortHash.length >= 7);
        assert.equal(commitResult.subject, 'feat: add feature file');
      }

      const branchHistory = await inspectGitCommits(worktreeDir, mainHead, 'main');
      assert.equal(branchHistory.scope, 'branch');
      assert.equal(branchHistory.commits.length, 1);
      assert.equal(branchHistory.commits[0].subject, 'feat: add feature file');
      assert.equal(branchHistory.commits[0].parentHash, mainHead);

      const commitFiles = await inspectCommitFiles(worktreeDir, branchHistory.commits[0]);
      assert.deepEqual(
        commitFiles.map((f) => ({ path: f.path, kind: f.kind })),
        [
          { path: 'base.txt', kind: 'modified' },
          { path: 'feature.ts', kind: 'added' },
        ],
      );
    } finally {
      await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('registers Git Changes sidebar view and title bar actions in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        views: {
          keera: Array<{ id: string; name: string }>;
        };
        commands: Array<{ command: string; title: string; icon?: string }>;
        menus: {
          'view/title': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    const views = manifest.contributes.views.keera;
    const agentsIdx = views.findIndex((v) => v.id === 'keera.agentsView');
    const gitChangesIdx = views.findIndex((v) => v.id === AGENT_GIT_CHANGES_VIEW_ID);
    assert.ok(gitChangesIdx > agentsIdx, 'Git Changes view must be positioned below Projects & Agents');
    assert.equal(views[gitChangesIdx].name, 'Git Changes');

    for (const cmdId of [
      COMMIT_AGENT_GIT_CHANGES_COMMAND,
      OPEN_ALL_AGENT_GIT_DIFFS_COMMAND,
      REFRESH_AGENT_GIT_CHANGES_COMMAND,
    ]) {
      assert.ok(
        manifest.contributes.commands.some((c) => c.command === cmdId),
        `package.json must declare ${cmdId}`,
      );
      assert.ok(
        manifest.contributes.menus['view/title'].some(
          (entry) =>
            entry.command === cmdId && entry.when === `view == ${AGENT_GIT_CHANGES_VIEW_ID}`,
        ),
        `view/title must expose ${cmdId} on ${AGENT_GIT_CHANGES_VIEW_ID}`,
      );
    }
  });
});

describe('codeReference', () => {
  const sampleProject: KeeraProject = {
    id: 10,
    name: 'Code Plugin',
    slug: 'code-plugin',
    path: '/workspace/code-plugin',
    language: 'typescript',
    workspace_id: 1,
    claude_status: 'idle',
  };

  const sampleAgent = normalizeAgent({
    id: '42',
    attributes: {
      project_id: 10,
      name: 'Code Reference Engineer',
      slug: 'code-reference-engineer',
      status: 'running',
      use_worktree: true,
      worktree_branch: 'feat/code-ref',
    },
  });

  const sampleWorktrees: KeeraWorktree[] = [
    {
      path: '/workspace/code-plugin/.claude/worktrees/agent-42',
      branch: 'feat/code-ref',
      head: 'abc123',
      detached: false,
      is_main: false,
      is_current: false,
      locked: false,
      prunable: false,
      agent_id: 42,
      agent_name: 'Code Reference Engineer',
    },
  ];

  it('computes 1-based line ranges for empty, single-line, multi-line, trailing-newline, and reversed selections', () => {
    assert.deepEqual(
      computeOneBasedLineRange({ startLine: 9, startCharacter: 4, endLine: 9, endCharacter: 4 }),
      { startLine: 10, endLine: 10 },
    );

    assert.deepEqual(
      computeOneBasedLineRange({ startLine: 9, startCharacter: 0, endLine: 9, endCharacter: 18 }),
      { startLine: 10, endLine: 10 },
    );

    assert.deepEqual(
      computeOneBasedLineRange({ startLine: 9, startCharacter: 0, endLine: 10, endCharacter: 0 }),
      { startLine: 10, endLine: 10 },
    );

    assert.deepEqual(
      computeOneBasedLineRange({ startLine: 9, startCharacter: 0, endLine: 25, endCharacter: 0 }),
      { startLine: 10, endLine: 25 },
    );

    assert.deepEqual(
      computeOneBasedLineRange({ startLine: 9, startCharacter: 2, endLine: 24, endCharacter: 12 }),
      { startLine: 10, endLine: 25 },
    );

    assert.deepEqual(
      computeOneBasedLineRange({ startLine: 24, startCharacter: 12, endLine: 9, endCharacter: 2 }),
      { startLine: 10, endLine: 25 },
    );
  });

  it('formats paths relative to the agent root when inside it and absolute otherwise', () => {
    assert.equal(
      formatReferencePath(
        '/workspace/code-plugin/.claude/worktrees/agent-42/src/extension.ts',
        '/workspace/code-plugin/.claude/worktrees/agent-42',
      ),
      'src/extension.ts',
    );

    assert.equal(
      formatReferencePath(
        '/workspace/code-plugin/.claude/worktrees/agent-42/..env',
        '/workspace/code-plugin/.claude/worktrees/agent-42',
      ),
      '..env',
    );

    assert.equal(
      formatReferencePath(
        '/workspace/other-repo/src/index.ts',
        '/workspace/code-plugin/.claude/worktrees/agent-42',
      ),
      '/workspace/other-repo/src/index.ts',
    );

    assert.equal(
      formatReferencePath('/workspace/code-plugin/src/index.ts', null),
      '/workspace/code-plugin/src/index.ts',
    );
  });

  it('formats single-line and multi-line @path#L references cleanly', () => {
    assert.equal(
      formatCodeReference({
        filePath: '/workspace/code-plugin/src/extension.ts',
        rootDirectory: '/workspace/code-plugin',
        selection: { startLine: 9, startCharacter: 0, endLine: 25, endCharacter: 0 },
      }),
      '@src/extension.ts#L10-L25',
    );

    assert.equal(
      formatCodeReference({
        filePath: '/workspace/code-plugin/src/extension.ts',
        rootDirectory: '/workspace/code-plugin',
        selection: { startLine: 9, startCharacter: 3, endLine: 9, endCharacter: 3 },
      }),
      '@src/extension.ts#L10',
    );
  });

  it('sends a formatted reference with trailing space to the active agent terminal using its worktree root', async () => {
    const sentInputs: Array<{ agentId: number; text: string }> = [];
    const opened: number[] = [];
    let pickCalled = false;

    const result = await referenceSelectionInAgent({
      getActiveEditor: () => ({
        uriScheme: 'file',
        fsPath: '/workspace/code-plugin/.claude/worktrees/agent-42/src/terminalBridge.ts',
        isUntitled: false,
        selection: { startLine: 46, startCharacter: 0, endLine: 51, endCharacter: 0 },
      }),
      getActiveAgentTarget: () => ({ project: sampleProject, agent: sampleAgent }),
      listAvailableAgents: () => [{ project: sampleProject, agent: sampleAgent }],
      isConnected: () => true,
      pickAgent: async () => {
        pickCalled = true;
        return undefined;
      },
      openAgentTerminal: (_project, agent) => {
        opened.push(agent.id);
      },
      sendInputToAgent: (agentId, text) => {
        sentInputs.push({ agentId, text });
        return true;
      },
      getWorktrees: async () => sampleWorktrees,
      showWarning: () => {
        assert.fail('should not warn');
      },
      showInfo: () => {
        assert.fail('should not show info');
      },
    });

    assert.equal(result.sent, true);
    assert.equal(result.reference, '@src/terminalBridge.ts#L47-L51');
    assert.equal(result.agentId, 42);
    assert.equal(pickCalled, false);
    assert.deepEqual(opened, []);
    assert.deepEqual(sentInputs, [{ agentId: 42, text: '@src/terminalBridge.ts#L47-L51 ' }]);
  });

  it('falls back to QuickPick when no agent terminal is open, opens the chosen terminal, and inserts the reference', async () => {
    const events: string[] = [];

    const result = await referenceSelectionInAgent({
      getActiveEditor: () => ({
        uriScheme: 'file',
        fsPath: '/external/notes/spec.md',
        isUntitled: false,
        selection: { startLine: 3, startCharacter: 0, endLine: 3, endCharacter: 0 },
      }),
      getActiveAgentTarget: () => undefined,
      listAvailableAgents: () => [{ project: sampleProject, agent: sampleAgent }],
      isConnected: () => true,
      pickAgent: async (candidates) => {
        events.push(`pick:${candidates.length}`);
        return candidates[0];
      },
      openAgentTerminal: (_project, agent) => {
        events.push(`open:${agent.id}`);
      },
      sendInputToAgent: (agentId, text) => {
        events.push(`send:${agentId}:${text}`);
        return true;
      },
      getWorktrees: async () => sampleWorktrees,
      showWarning: () => {
        assert.fail('should not warn');
      },
      showInfo: () => {
        assert.fail('should not show info');
      },
    });

    assert.equal(result.sent, true);
    assert.deepEqual(events, [
      'pick:1',
      'open:42',
      'send:42:@/external/notes/spec.md#L4 ',
    ]);
  });

  it('handles no active editor, untitled files, non-file schemes, no agents, and disconnected terminals cleanly', async () => {
    const warnings: string[] = [];
    const infos: string[] = [];

    const baseDeps = {
      getActiveAgentTarget: () => undefined,
      listAvailableAgents: () => [],
      isConnected: () => true,
      pickAgent: async () => undefined,
      openAgentTerminal: () => {},
      sendInputToAgent: () => true,
      getWorktrees: async () => [],
      showWarning: (msg: string) => warnings.push(msg),
      showInfo: (msg: string) => infos.push(msg),
    };

    assert.equal(
      (await referenceSelectionInAgent({ ...baseDeps, getActiveEditor: () => undefined })).sent,
      false,
    );
    assert.match(warnings[0], /No active editor/);

    assert.equal(
      (
        await referenceSelectionInAgent({
          ...baseDeps,
          getActiveEditor: () => ({
            uriScheme: 'untitled',
            fsPath: 'Untitled-1',
            isUntitled: true,
            selection: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 0 },
          }),
        })
      ).sent,
      false,
    );
    assert.match(warnings[1], /untitled file/i);

    assert.equal(
      (
        await referenceSelectionInAgent({
          ...baseDeps,
          getActiveEditor: () => ({
            uriScheme: 'keera-git',
            fsPath: '/src/app.ts',
            isUntitled: false,
            selection: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 0 },
          }),
        })
      ).sent,
      false,
    );
    assert.match(warnings[2], /local files on disk/i);

    assert.equal(
      (
        await referenceSelectionInAgent({
          ...baseDeps,
          getActiveEditor: () => ({
            uriScheme: 'file',
            fsPath: '/workspace/code-plugin/src/app.ts',
            isUntitled: false,
            selection: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 0 },
          }),
        })
      ).sent,
      false,
    );
    assert.match(infos[0], /No Keera agents available/);

    assert.equal(
      (
        await referenceSelectionInAgent({
          ...baseDeps,
          isConnected: () => false,
          getActiveEditor: () => ({
            uriScheme: 'file',
            fsPath: '/workspace/code-plugin/src/app.ts',
            isUntitled: false,
            selection: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 0 },
          }),
        })
      ).sent,
      false,
    );
    assert.match(warnings[3], /Not connected to Keera/);

    assert.equal(
      (
        await referenceSelectionInAgent({
          ...baseDeps,
          getActiveEditor: () => ({
            uriScheme: 'file',
            fsPath: '/workspace/code-plugin/src/app.ts',
            isUntitled: false,
            selection: { startLine: 0, startCharacter: 0, endLine: 0, endCharacter: 0 },
          }),
          getActiveAgentTarget: () => ({ project: sampleProject, agent: sampleAgent }),
          sendInputToAgent: () => false,
        })
      ).sent,
      false,
    );
    assert.match(warnings[4], /disconnected/i);
  });

  it('registers command, editor/context menu, and keybinding in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; title: string; category?: string; icon?: string }>;
        menus: {
          'editor/context'?: Array<{ command: string; when?: string; group?: string }>;
        };
        keybindings?: Array<{ command: string; key: string; mac?: string; when?: string }>;
      };
    };

    const command = manifest.contributes.commands.find(
      (c) => c.command === REFERENCE_SELECTION_COMMAND,
    );
    assert.ok(command, 'keera.referenceSelectionInAgent command must be registered');
    assert.equal(command.category, 'Keera');

    const editorContextEntries = manifest.contributes.menus['editor/context'] ?? [];
    assert.ok(
      editorContextEntries.some(
        (entry) =>
          entry.command === REFERENCE_SELECTION_COMMAND && entry.when === 'editorTextFocus',
      ),
      'editor/context must expose keera.referenceSelectionInAgent when editorTextFocus',
    );

    const keybinding = (manifest.contributes.keybindings ?? []).find(
      (kb) => kb.command === REFERENCE_SELECTION_COMMAND,
    );
    assert.ok(keybinding, 'keybinding must be registered for keera.referenceSelectionInAgent');
    assert.equal(keybinding.key, 'ctrl+alt+k');
    assert.equal(keybinding.mac, 'cmd+alt+k');
    assert.equal(keybinding.when, 'editorTextFocus');
  });
});

describe('projectCommands', () => {
  const sampleProject: KeeraProject = {
    id: 7,
    name: 'Code Plugin',
    slug: 'code-plugin',
    path: '/workspace/code-plugin',
    language: 'typescript',
    workspace_id: 1,
    claude_status: 'idle',
  };

  const makeAgent = (id: number, name: string, status: KeeraAgent['status'] = 'running'): KeeraAgent => ({
    id,
    project_id: sampleProject.id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    description: null,
    provider: 'claude',
    model: 'claude-opus-5',
    system_prompt: null,
    agent_type: 'software_engineer',
    status,
    attention_kind: null,
    attention_prompt: null,
    flags: {},
    dangerously_skip_permissions: false,
    plan_mode: false,
    task_id: null,
    orchestrator_id: null,
    created_at: null,
  });

  const sampleCommands: KeeraCommand[] = [
    {
      id: 1,
      project_id: 7,
      label: 'Run Tests',
      command: 'npm test',
      description: 'Execute unit tests',
      category: 'Test',
      shortcut: 'Cmd+T',
      kind: 'run',
      run: null,
    },
    {
      id: 2,
      project_id: 7,
      label: 'Install Deps',
      command: 'npm install',
      description: '',
      category: 'Setup',
      shortcut: '',
      kind: 'setup',
      run: null,
    },
  ];

  it('formats multiline shell commands with backslash continuations and leading operators cleanly', () => {
    assert.equal(formatShellCommand('  npm test  '), 'npm test');
    assert.equal(formatShellCommand('export PORT=8001\r\n./alata serve --port=$PORT\n'), 'export PORT=8001\n./alata serve --port=$PORT');

    const reportedCommand = [
      'MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")',
      '        && rm -rf .venv && ln -s "$MAIN/.venv" .venv \\',
      '        && cp "$MAIN/.env" .env',
      '        && cp "$MAIN/service.json" ./service.json \\',
      '        && PYTHONPATH=. ./alata migrate',
      '        && PYTHONPATH=. ./alata serve --port=8001',
    ].join('\n');

    assert.equal(
      formatShellCommand(reportedCommand),
      'MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)") && rm -rf .venv && ln -s "$MAIN/.venv" .venv && cp "$MAIN/.env" .env && cp "$MAIN/service.json" ./service.json && PYTHONPATH=. ./alata migrate && PYTHONPATH=. ./alata serve --port=8001',
    );

    assert.equal(
      formatShellCommand('npm install &&\n  npm run build ||\n  echo failed'),
      'npm install && npm run build || echo failed',
    );
    assert.equal(
      formatShellCommand('echo foo \\   \n  --bar'),
      'echo foo --bar',
    );
    assert.equal(
      formatShellCommand('echo hel\\\nlo'),
      'echo hello',
    );
    assert.equal(
      formatShellCommand('echo \\\\\necho done'),
      'echo \\\\\necho done',
    );
    assert.throws(() => formatShellCommand('   \n  '), /Command text is empty/);
  });

  it('builds worktree shell terminal descriptors with worktree cwd and Keera env vars', () => {
    const agent = makeAgent(42, 'Backend Engineer');
    const descriptor = buildWorktreeShellTerminalDescriptor(
      { project: sampleProject, agent },
      sampleCommands[0],
      '/workspace/code-plugin/.claude/worktrees/agent-42',
    );
    assert.equal(descriptor.name, 'Keera: Run Tests (Backend Engineer)');
    assert.equal(descriptor.cwd, '/workspace/code-plugin/.claude/worktrees/agent-42');
    assert.deepEqual(descriptor.env, {
      KEERA_PROJECT_ROOT: '/workspace/code-plugin',
      KEERA_WORKTREE: '/workspace/code-plugin/.claude/worktrees/agent-42',
      KEERA_AGENT_ID: '42',
    });

    const fallbackDescriptor = buildWorktreeShellTerminalDescriptor(
      { project: sampleProject, agent },
      { label: '', command: 'echo hello\n  && echo world' },
      '/workspace/code-plugin/.claude/worktrees/agent-42',
    );
    assert.equal(fallbackDescriptor.name, 'Keera: echo hello && echo world (Backend Engineer)');
  });

  it('builds command quick-pick items with icons, metadata, and single-line command preview', () => {
    const items = buildCommandQuickPickItems([
      ...sampleCommands,
      {
        id: 3,
        project_id: 7,
        label: 'Serve',
        command: 'PYTHONPATH=. ./alata migrate \\\n  && PYTHONPATH=. ./alata serve --port=8001',
        description: 'Run dev server',
        category: 'Dev',
        shortcut: '',
        kind: 'run',
        run: null,
      },
    ]);
    assert.equal(items.length, 3);
    assert.equal(items[0].label, '$(play) Run Tests');
    assert.equal(items[0].description, 'Test · Cmd+T');
    assert.equal(items[0].detail, '$ npm test — Execute unit tests');
    assert.equal(items[1].label, '$(tools) Install Deps');
    assert.equal(items[1].description, 'Setup · setup');
    assert.equal(items[1].detail, '$ npm install');
    assert.equal(
      items[2].detail,
      '$ PYTHONPATH=. ./alata migrate \\ && PYTHONPATH=. ./alata serve --port=8001 — Run dev server',
    );
  });

  it('prioritizes agents with open terminals when picking a target', () => {
    const agentA = makeAgent(1, 'Alpha', 'idle');
    const agentB = makeAgent(2, 'Beta', 'running');
    const items = buildAgentTargetPickItems(
      [
        { project: sampleProject, agent: agentA },
        { project: sampleProject, agent: agentB },
      ],
      new Set([2]),
    );
    assert.deepEqual(
      items.map((item) => item.label),
      ['Beta', 'Alpha'],
    );
    assert.match(items[0].description, /terminal open/);
    assert.doesNotMatch(items[1].description, /terminal open/);
  });

  it('runs a selected multiline project command in a worktree shell instead of the agent chat PTY', async () => {
    const agent = makeAgent(11, 'Commands Engineer');
    const target: AgentTerminalTarget = { project: sampleProject, agent };
    const worktreePath = '/workspace/code-plugin/.claude/worktrees/agent-11';
    const executed: WorktreeShellExecutionRequest[] = [];
    let targetPickerCalled = false;

    const multilineCommand: KeeraCommand = {
      id: 9,
      project_id: 7,
      label: 'Start Server',
      command:
        'MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")\n  && cp "$MAIN/.env" .env \\\n  && PYTHONPATH=. ./alata serve --port=8001',
      description: 'Setup and start server',
      category: 'Dev',
      shortcut: '',
      kind: 'run',
      run: null,
    };

    const result = await executeProjectCommandFlow({
      activeTerminalTarget: target,
      getAvailableTargets: () => [target],
      pickTarget: () => {
        targetPickerCalled = true;
        return undefined;
      },
      resolveWorktreeDirectory: async () => ({
        ok: true,
        path: worktreePath,
        source: 'worktree',
      }),
      listCommands: async () => [multilineCommand],
      pickCommand: (items) => items[0],
      runInWorktreeShell: (request) => {
        executed.push(request);
      },
      showInfo: () => {},
      showWarning: () => {},
      showError: () => {},
    });

    assert.equal(targetPickerCalled, false);
    assert.equal(result.status, 'executed');
    assert.equal(result.cwd, worktreePath);
    assert.equal(executed.length, 1);
    assert.equal(executed[0].target.agent.id, 11);
    assert.equal(executed[0].cwd, worktreePath);
    assert.equal(
      executed[0].shellCommand,
      'MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)") && cp "$MAIN/.env" .env && PYTHONPATH=. ./alata serve --port=8001',
    );
  });

  it('handles missing worktree directories, empty commands, missing targets, cancellations, and API errors cleanly', async () => {
    const agent = makeAgent(12, 'Engineer');
    const target: AgentTerminalTarget = { project: sampleProject, agent };
    const infos: string[] = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    const validDir = async () => ({
      ok: true as const,
      path: '/workspace/code-plugin/.claude/worktrees/agent-12',
      source: 'worktree' as const,
    });

    const noTargetResult = await executeProjectCommandFlow({
      getAvailableTargets: () => [],
      pickTarget: () => undefined,
      resolveWorktreeDirectory: validDir,
      listCommands: async () => sampleCommands,
      pickCommand: (items) => items[0],
      runInWorktreeShell: () => {},
      showInfo: (m) => infos.push(m),
      showWarning: (m) => warnings.push(m),
      showError: (prefix, err) => errors.push(`${prefix}: ${String(err)}`),
    });
    assert.equal(noTargetResult.status, 'no_target');
    assert.equal(warnings.length, 1);

    let listCommandsCalledForMissingDir = false;
    const missingDirResult = await executeProjectCommandFlow({
      explicitTarget: target,
      getAvailableTargets: () => [target],
      pickTarget: () => undefined,
      resolveWorktreeDirectory: async () => ({
        ok: false,
        error: 'Worktree directory does not exist on disk: /missing/worktree',
      }),
      listCommands: async () => {
        listCommandsCalledForMissingDir = true;
        return sampleCommands;
      },
      pickCommand: (items) => items[0],
      runInWorktreeShell: () => {},
      showInfo: (m) => infos.push(m),
      showWarning: (m) => warnings.push(m),
      showError: (prefix, err) =>
        errors.push(`${prefix}: ${err instanceof Error ? err.message : String(err)}`),
    });
    assert.equal(missingDirResult.status, 'error');
    assert.equal(listCommandsCalledForMissingDir, false);
    assert.match(
      errors[0],
      /Failed to resolve agent worktree directory: Worktree directory does not exist on disk/,
    );

    const emptyResult = await executeProjectCommandFlow({
      explicitTarget: target,
      getAvailableTargets: () => [target],
      pickTarget: () => undefined,
      resolveWorktreeDirectory: validDir,
      listCommands: async () => [],
      pickCommand: (items) => items[0],
      runInWorktreeShell: () => {},
      showInfo: (m) => infos.push(m),
      showWarning: (m) => warnings.push(m),
      showError: (prefix, err) => errors.push(`${prefix}: ${String(err)}`),
    });
    assert.equal(emptyResult.status, 'empty');
    assert.match(infos[0], /No commands configured for project "Code Plugin"/);

    const errorResult = await executeProjectCommandFlow({
      explicitTarget: target,
      getAvailableTargets: () => [target],
      pickTarget: () => undefined,
      resolveWorktreeDirectory: validDir,
      listCommands: async () => {
        throw new KeeraApiError('Server offline', 0);
      },
      pickCommand: (items) => items[0],
      runInWorktreeShell: () => {},
      showInfo: (m) => infos.push(m),
      showWarning: (m) => warnings.push(m),
      showError: (prefix, err) =>
        errors.push(`${prefix}: ${err instanceof Error ? err.message : String(err)}`),
    });
    assert.equal(errorResult.status, 'error');
    assert.match(errors[1], /Failed to load project commands: Server offline/);

    const cancelledResult = await executeProjectCommandFlow({
      explicitTarget: target,
      getAvailableTargets: () => [target],
      pickTarget: () => undefined,
      resolveWorktreeDirectory: validDir,
      listCommands: async () => sampleCommands,
      pickCommand: () => undefined,
      runInWorktreeShell: () => {},
      showInfo: (m) => infos.push(m),
      showWarning: (m) => warnings.push(m),
      showError: (prefix, err) => errors.push(`${prefix}: ${String(err)}`),
    });
    assert.equal(cancelledResult.status, 'cancelled');
  });

  it('registers Run Project Command in terminal title bar, terminal context, and agent menu in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; icon?: string }>;
        menus: {
          'terminal/title/context'?: Array<{ command: string; when: string; group: string }>;
          'terminal/context'?: Array<{ command: string; when: string; group: string }>;
          'view/item/context': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    assert.ok(
      manifest.contributes.commands.some((entry) => entry.command === RUN_PROJECT_COMMAND_ID),
      'package.json must declare keera.runProjectCommand',
    );

    const terminalTitleEntries = manifest.contributes.menus['terminal/title/context'] ?? [];
    assert.ok(
      terminalTitleEntries.some(
        (entry) =>
          entry.command === RUN_PROJECT_COMMAND_ID &&
          entry.when === AGENT_TERMINAL_ACTIVE_CONTEXT,
      ),
      'terminal/title/context must expose keera.runProjectCommand when an agent terminal is active',
    );

    const terminalContextEntries = manifest.contributes.menus['terminal/context'] ?? [];
    assert.ok(
      terminalContextEntries.some(
        (entry) =>
          entry.command === RUN_PROJECT_COMMAND_ID &&
          entry.when === AGENT_TERMINAL_ACTIVE_CONTEXT,
      ),
      'terminal/context must expose keera.runProjectCommand when an agent terminal is active',
    );

    const agentContextEntries = manifest.contributes.menus['view/item/context'].filter(
      (entry) => entry.when === 'view == keera.agentsView && viewItem == keeraAgent',
    );
    assert.ok(
      agentContextEntries.some((entry) => entry.command === RUN_PROJECT_COMMAND_ID),
      'keeraAgent context menu must expose keera.runProjectCommand',
    );
  });
});

describe('settings', () => {
  it('extracts commands, activitybar focus command, and platform-specific keybindings from manifest', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ExtensionPackageManifest;

    const macShortcuts = extractKeeraShortcuts(manifest, 'darwin');
    const winShortcuts = extractKeeraShortcuts(manifest, 'win32');

    const macSidebar = macShortcuts.find((s) => s.command === 'workbench.view.extension.keera');
    assert.ok(macSidebar, 'should include workbench.view.extension.keera from viewsContainers');
    assert.equal(macSidebar.keybinding, 'ctrl+shift+k');
    assert.deepEqual(macSidebar.keyParts, ['Ctrl', 'Shift', 'K']);

    const winSidebar = winShortcuts.find((s) => s.command === 'workbench.view.extension.keera');
    assert.ok(winSidebar);
    assert.equal(winSidebar.keybinding, 'ctrl+shift+alt+k');
    assert.deepEqual(winSidebar.keyParts, ['Ctrl', 'Shift', 'Alt', 'K']);

    assert.ok(
      macShortcuts.some((s) => s.command === 'keera.openSettings'),
      'should include keera.openSettings',
    );
    assert.ok(
      macShortcuts.some((s) => s.command === 'keera.runProjectCommand'),
      'should include keera.runProjectCommand',
    );
    assert.ok(
      macShortcuts.some((s) => s.command === 'keera.viewAgentGitChanges'),
      'should include keera.viewAgentGitChanges',
    );
    assert.ok(
      macShortcuts.some((s) => s.command === 'keera.switchAgentWorkspace'),
      'should include keera.switchAgentWorkspace',
    );
    assert.ok(
      macShortcuts.some((s) => s.command === 'keera.openEngineeringManager'),
      'should include keera.openEngineeringManager',
    );

    const macRef = macShortcuts.find((s) => s.command === 'keera.referenceSelectionInAgent');
    assert.ok(macRef);
    assert.equal(macRef.keybinding, 'cmd+alt+k');
    assert.deepEqual(macRef.keyParts, ['Cmd', 'Option', 'K']);
    assert.equal(macRef.when, 'editorTextFocus');

    const winRef = winShortcuts.find((s) => s.command === 'keera.referenceSelectionInAgent');
    assert.ok(winRef);
    assert.equal(winRef.keybinding, 'ctrl+alt+k');
    assert.deepEqual(winRef.keyParts, ['Ctrl', 'Alt', 'K']);

    assert.equal(macShortcuts[0].keybinding !== null, true, 'assigned shortcuts should sort first');
  });

  it('resolves platform keybindings and formats chords cleanly', () => {
    const binding = {
      command: 'keera.test',
      key: 'ctrl+k ctrl+s',
      mac: 'cmd+k cmd+s',
      win: 'ctrl+alt+s',
      linux: 'ctrl+shift+s',
    };

    assert.equal(resolvePlatformKeybinding(binding, 'darwin'), 'cmd+k cmd+s');
    assert.equal(resolvePlatformKeybinding(binding, 'win32'), 'ctrl+alt+s');
    assert.equal(resolvePlatformKeybinding(binding, 'linux'), 'ctrl+shift+s');
    assert.deepEqual(formatKeybindingParts('cmd+k cmd+s', 'darwin'), [
      'Cmd',
      'K',
      'then',
      'Cmd',
      'S',
    ]);
  });

  it('extracts keera.* extension settings and detects modified values', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ExtensionPackageManifest;

    const settings = extractKeeraSettings(manifest, (shortKey, defaultValue) => {
      if (shortKey === 'serverUrl') {
        return 'http://127.0.0.1:5050';
      }
      return defaultValue;
    });

    const serverUrl = settings.find((s) => s.fullKey === 'keera.serverUrl');
    assert.ok(serverUrl);
    assert.equal(serverUrl.label, 'Server URL');
    assert.equal(serverUrl.inputType, 'string');
    assert.equal(serverUrl.value, 'http://127.0.0.1:5050');
    assert.equal(serverUrl.defaultValue, 'http://127.0.0.1:4545');
    assert.equal(serverUrl.isModified, true);

    assert.equal(
      settings.some((s) => s.fullKey === 'keera.pollIntervalMs'),
      false,
      'live updates replaced polling, so no poll interval setting is contributed',
    );
  });

  it('validates setting updates for URLs, numbers, booleans, and enums', () => {
    assert.deepEqual(
      validateSettingValue('keera.serverUrl', { type: 'string' }, 'http://127.0.0.1:4545/'),
      { ok: true, value: 'http://127.0.0.1:4545' },
    );

    const badScheme = validateSettingValue(
      'keera.serverUrl',
      { type: 'string' },
      'javascript:alert(1)',
    );
    assert.equal(badScheme.ok, false);

    assert.deepEqual(
      validateSettingValue(
        'keera.exampleNumber',
        { type: 'number', minimum: 2000, maximum: 60000 },
        5000,
      ),
      { ok: true, value: 5000 },
    );
    assert.equal(
      validateSettingValue(
        'keera.exampleNumber',
        { type: 'number', minimum: 2000, maximum: 60000 },
        500,
      ).ok,
      false,
    );
    assert.equal(
      validateSettingValue(
        'keera.exampleNumber',
        { type: 'number', minimum: 2000, maximum: 60000 },
        120000,
      ).ok,
      false,
    );
    assert.deepEqual(
      validateSettingValue('keera.enableFeature', { type: 'boolean' }, true),
      { ok: true, value: true },
    );
    assert.equal(
      validateSettingValue('keera.mode', { type: 'string', enum: ['fast', 'full'] }, 'invalid').ok,
      false,
    );
    assert.equal(humanizeCamelCase('agentCliId'), 'Agent CLI ID');
  });

  it('escapes HTML, guards JSON script payloads, and renders strict CSP with nonce', () => {
    assert.equal(
      escapeHtml(`<script>alert("x" & 'y')</script>`),
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
    );

    const serialized = serializeJsonForHtmlScript({ payload: '</script><img onerror=alert(1)>' });
    assert.equal(serialized.includes('</script>'), false);
    assert.equal(serialized.includes('\\u003c/script\\u003e'), true);

    const nonceA = generateNonce();
    const nonceB = generateNonce();
    assert.ok(nonceA.length >= 16);
    assert.notEqual(nonceA, nonceB);

    const html = buildSettingsHtml(
      {
        extensionVersion: '0.1.0<script>',
        extensionId: 'keera.keera-vscode',
        shortcuts: [
          {
            command: 'keera.test',
            title: 'Test <b>Command</b>',
            category: 'Keera',
            keybinding: 'cmd+alt+k',
            keyParts: ['Cmd', 'Option', 'K'],
            when: 'editorTextFocus',
          },
        ],
        settings: [
          {
            fullKey: 'keera.serverUrl',
            shortKey: 'serverUrl',
            label: 'Server URL',
            description: 'Base URL',
            inputType: 'string',
            value: 'http://127.0.0.1:4545',
            defaultValue: 'http://127.0.0.1:4545',
            isModified: false,
          },
        ],
      },
      'vscode-webview://test-origin',
      nonceA,
    );

    assert.ok(
      html.includes(
        `default-src &#39;none&#39;; style-src vscode-webview://test-origin &#39;nonce-${nonceA}&#39;; script-src &#39;nonce-${nonceA}&#39;`,
      ),
      'CSP meta tag must enforce strict nonce-based policy',
    );
    assert.equal(html.includes('unsafe-inline'), false);
    assert.equal(html.includes('unsafe-eval'), false);
    assert.equal(html.includes('innerHTML'), false);
    assert.equal(html.includes('0.1.0<script>'), false);
    assert.ok(html.includes('v0.1.0&lt;script&gt;'));
    assert.ok(html.includes('var(--vscode-editor-background)'));
  });

  it('registers keera.openSettings command with settings-gear icon and sidebar header menus in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; title: string; category?: string; icon?: string }>;
        menus: {
          'view/title': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    const cmd = manifest.contributes.commands.find((c) => c.command === OPEN_SETTINGS_COMMAND);
    assert.ok(cmd, 'package.json must declare keera.openSettings');
    assert.equal(cmd.title, 'Open Settings');
    assert.equal(cmd.category, 'Keera');
    assert.equal(cmd.icon, '$(settings-gear)');

    const viewTitleEntries = manifest.contributes.menus['view/title'].filter(
      (entry) => entry.command === OPEN_SETTINGS_COMMAND,
    );
    assert.ok(
      viewTitleEntries.some((entry) => entry.when.includes('keera.agentsView')),
      'view/title must expose keera.openSettings on keera.agentsView',
    );
  });
});

describe('sidebarKeybinding', () => {
  it('registers a non-conflicting keybinding for workbench.view.extension.keera in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        viewsContainers: {
          activitybar: Array<{ id: string; title: string }>;
        };
        keybindings?: Array<{ command: string; key: string; mac?: string; when?: string }>;
      };
    };

    const keeraContainer = manifest.contributes.viewsContainers.activitybar.find(
      (container) => container.id === 'keera',
    );
    assert.ok(keeraContainer, 'package.json must declare the keera activitybar view container');

    const keybindings = manifest.contributes.keybindings ?? [];
    const sidebarBinding = keybindings.find(
      (entry) => entry.command === `workbench.view.extension.${keeraContainer.id}`,
    );
    assert.ok(sidebarBinding, 'package.json must bind workbench.view.extension.keera');
    assert.equal(sidebarBinding.key, 'ctrl+shift+alt+k');
    assert.equal(sidebarBinding.mac, 'ctrl+shift+k');
    assert.equal(sidebarBinding.when, undefined);

    const normalizeChord = (binding: string) =>
      binding
        .toLowerCase()
        .split('+')
        .map((part) => part.trim())
        .sort()
        .join('+');

    const defaultKeys = keybindings.map((entry) => normalizeChord(entry.key));
    const macKeys = keybindings.map((entry) => normalizeChord(entry.mac ?? entry.key));
    assert.equal(
      new Set(defaultKeys).size,
      defaultKeys.length,
      'contributed Windows/Linux keybindings must not conflict with each other',
    );
    assert.equal(
      new Set(macKeys).size,
      macKeys.length,
      'contributed macOS keybindings must not conflict with each other',
    );

    const reservedDefaultKeys = new Set([
      'ctrl+shift+k',
      'ctrl+k',
      'ctrl+shift+e',
      'ctrl+shift+f',
      'ctrl+shift+g',
      'ctrl+shift+d',
      'ctrl+shift+x',
    ].map(normalizeChord));
    const reservedMacKeys = new Set([
      'cmd+shift+k',
      'cmd+k',
      'cmd+shift+e',
      'cmd+shift+f',
      'ctrl+shift+g',
      'cmd+shift+d',
      'cmd+shift+x',
      'cmd+alt+0',
    ].map(normalizeChord));

    assert.ok(
      !reservedDefaultKeys.has(normalizeChord(sidebarBinding.key)),
      'Windows/Linux sidebar shortcut must not conflict with built-in VS Code defaults',
    );
    assert.ok(
      !reservedMacKeys.has(normalizeChord(sidebarBinding.mac)),
      'macOS sidebar shortcut must not conflict with built-in VS Code defaults',
    );
  });
});

describe('sidebarSocket', () => {
  it('builds the Reverb app URL from the server URL', () => {
    assert.equal(
      buildSidebarSocketUrl('https://keera.example:8443/'),
      'wss://keera.example:8443/app/local?protocol=7&client=keera-vscode',
    );
    assert.equal(
      buildSidebarSocketUrl('http://127.0.0.1:4545'),
      'ws://127.0.0.1:4545/app/local?protocol=7&client=keera-vscode',
    );
  });

  it('backs off exponentially up to the cap', () => {
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6].map((attempt) => reconnectDelayMs(attempt, 1000, 30000)),
      [1000, 2000, 4000, 8000, 16000, 30000, 30000],
    );
  });

  it('parses sidebar changes whether data is an object or a JSON string', () => {
    const fromObject = parsePusherFrame(
      JSON.stringify({ event: 'changed', channel: 'sidebar-tasks', data: { project_id: 4 } }),
    );
    const fromString = parsePusherFrame(
      JSON.stringify({ event: 'changed', channel: 'sidebar-inbox', data: '{"project_id":null}' }),
    );
    assert.ok(fromObject && fromString);
    assert.deepEqual(sidebarChangeFromFrame(fromObject), { scope: 'tasks', projectId: 4 });
    assert.deepEqual(sidebarChangeFromFrame(fromString), { scope: 'inbox', projectId: null });
  });

  it('ignores malformed frames, unknown channels and other events', () => {
    assert.equal(parsePusherFrame('not json'), null);
    assert.equal(parsePusherFrame(JSON.stringify({ data: {} })), null);
    const unknown = parsePusherFrame(
      JSON.stringify({ event: 'changed', channel: 'sidebar-engineering-manager', data: {} }),
    );
    assert.ok(unknown);
    assert.equal(sidebarChangeFromFrame(unknown), null);
    const other = parsePusherFrame(
      JSON.stringify({ event: 'pusher_internal:subscription_succeeded', channel: 'sidebar-agents', data: {} }),
    );
    assert.ok(other);
    assert.equal(sidebarChangeFromFrame(other), null);
  });

  describe('against a Pusher-protocol server', () => {
    interface FakeReverb {
      server: WebSocketServer;
      port: number;
      subscriptions: string[];
      sockets: Set<WsClient>;
    }

    const startServer = async (port = 0): Promise<FakeReverb> => {
      const server = new WebSocketServer({ host: '127.0.0.1', port });
      await new Promise<void>((resolve) => server.once('listening', () => resolve()));
      const fake: FakeReverb = {
        server,
        port: (server.address() as AddressInfo).port,
        subscriptions: [],
        sockets: new Set(),
      };
      server.on('connection', (socket, request) => {
        assert.equal(request.url, '/app/local?protocol=7&client=keera-vscode');
        fake.sockets.add(socket);
        socket.on('close', () => fake.sockets.delete(socket));
        socket.on('message', (raw) => {
          const message = JSON.parse(raw.toString()) as { event: string; data: { channel: string } };
          if (message.event === 'pusher:subscribe') {
            fake.subscriptions.push(message.data.channel);
          }
        });
        socket.send(
          JSON.stringify({
            event: 'pusher:connection_established',
            data: JSON.stringify({ socket_id: '1.1', activity_timeout: 120 }),
          }),
        );
      });
      return fake;
    };

    const stopServer = async (fake: FakeReverb) => {
      for (const socket of fake.sockets) {
        socket.terminate();
      }
      await new Promise<void>((resolve) => fake.server.close(() => resolve()));
    };

    const broadcast = (fake: FakeReverb, channel: string, projectId: number | null) => {
      for (const socket of fake.sockets) {
        socket.send(JSON.stringify({ event: 'changed', channel, data: { project_id: projectId } }));
      }
    };

    const waitFor = async (predicate: () => boolean, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > deadline) {
          throw new Error('timed out waiting for condition');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    const createRecorder = () => {
      const recorder = {
        connected: 0,
        disconnects: [] as string[],
        batches: [] as SidebarChange[][],
      };
      return {
        recorder,
        handlers: {
          onConnected: () => {
            recorder.connected += 1;
          },
          onDisconnected: (reason: string) => {
            recorder.disconnects.push(reason);
          },
          onChanges: (changes: SidebarChange[]) => {
            recorder.batches.push(changes);
          },
        },
      };
    };

    it('subscribes to every sidebar channel and coalesces bursts into one batch', async () => {
      const fake = await startServer();
      const { recorder, handlers } = createRecorder();
      const socket = new SidebarSocket(() => `http://127.0.0.1:${fake.port}`, handlers, {
        coalesceMs: 30,
      });
      try {
        socket.start();
        await waitFor(() => fake.subscriptions.length === 4);
        assert.deepEqual(fake.subscriptions, [
          'sidebar-agents',
          'sidebar-inbox',
          'sidebar-tasks',
          'sidebar-projects',
        ]);
        assert.equal(recorder.connected, 1);
        assert.equal(socket.isConnected, true);

        broadcast(fake, 'sidebar-agents', 3);
        broadcast(fake, 'sidebar-tasks', 3);
        broadcast(fake, 'sidebar-engineering-manager', null);
        await waitFor(() => recorder.batches.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 60));

        assert.deepEqual(recorder.batches, [
          [
            { scope: 'agents', projectId: 3 },
            { scope: 'tasks', projectId: 3 },
          ],
        ]);
      } finally {
        socket.dispose();
        await stopServer(fake);
      }
    });

    it('reconnects with backoff after the server restarts and reports each reconnect', async () => {
      let fake = await startServer();
      const port = fake.port;
      const { recorder, handlers } = createRecorder();
      const socket = new SidebarSocket(() => `http://127.0.0.1:${port}`, handlers, {
        baseReconnectDelayMs: 20,
        maxReconnectDelayMs: 80,
      });
      try {
        socket.start();
        await waitFor(() => recorder.connected === 1);

        await stopServer(fake);
        await waitFor(() => recorder.disconnects.length >= 2);
        assert.equal(socket.isConnected, false);

        fake = await startServer(port);
        await waitFor(() => recorder.connected === 2);
        await waitFor(() => fake.subscriptions.length === 4);
        assert.equal(socket.isConnected, true);
      } finally {
        socket.dispose();
        await stopServer(fake);
      }
    });

    it('stops reconnecting once disposed', async () => {
      const fake = await startServer();
      const { recorder, handlers } = createRecorder();
      const socket = new SidebarSocket(() => `http://127.0.0.1:${fake.port}`, handlers, {
        baseReconnectDelayMs: 10,
      });
      socket.start();
      await waitFor(() => recorder.connected === 1);
      socket.dispose();
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(fake.sockets.size, 0);
      assert.equal(recorder.disconnects.length, 0);
      await stopServer(fake);
    });
  });
});

describe('planSidebarRefresh', () => {
  it('refetches everything when projects change', () => {
    assert.equal(planSidebarRefresh([{ scope: 'projects', projectId: 2 }], 1).full, true);
  });

  it('refetches only the agents of the changed projects and the active worktrees', () => {
    const plan = planSidebarRefresh(
      [
        { scope: 'agents', projectId: 1 },
        { scope: 'agents', projectId: 2 },
        { scope: 'agents', projectId: 1 },
      ],
      1,
    );
    assert.deepEqual(plan, {
      full: false,
      inbox: false,
      agentProjectIds: [1, 2],
      tasks: false,
      worktrees: true,
    });
  });

  it('refetches all agents for an unscoped agents change', () => {
    assert.equal(planSidebarRefresh([{ scope: 'agents', projectId: null }], null).agentProjectIds, 'all');
  });

  it('refetches tasks only when the change touches the active project', () => {
    assert.equal(planSidebarRefresh([{ scope: 'tasks', projectId: 2 }], 1).tasks, false);
    assert.equal(planSidebarRefresh([{ scope: 'tasks', projectId: 1 }], 1).tasks, true);
    assert.equal(planSidebarRefresh([{ scope: 'tasks', projectId: null }], 1).tasks, true);
    assert.equal(planSidebarRefresh([{ scope: 'tasks', projectId: 1 }], null).tasks, false);
  });

  it('refetches the inbox for inbox changes', () => {
    const plan = planSidebarRefresh([{ scope: 'inbox', projectId: 5 }], 1);
    assert.equal(plan.inbox, true);
    assert.deepEqual(plan.agentProjectIds, []);
    assert.equal(plan.worktrees, false);
  });
});

describe('worktreeActions', () => {
  const makeWorktree = (overrides: Partial<{
    path: string;
    branch: string | null;
    head: string | null;
    detached: boolean;
    is_main: boolean;
    is_current: boolean;
    locked: boolean;
    prunable: boolean;
    agent_id: number | null;
    agent_name: string | null;
  }> = {}) => ({
    path: '/tmp/repo/.claude/worktrees/agent-1',
    branch: 'feat/test',
    head: 'abc1234',
    detached: false,
    is_main: false,
    is_current: false,
    locked: false,
    prunable: false,
    agent_id: 1,
    agent_name: 'Builder',
    ...overrides,
  });

  it('formats display names, resolves main repo root, and identifies main worktrees', () => {
    const mainWt = makeWorktree({
      path: '/tmp/my-repo',
      branch: 'main',
      is_main: true,
      agent_id: null,
      agent_name: null,
    });
    const agentWt = makeWorktree({
      path: '/tmp/my-repo/.claude/worktrees/agent-7',
      agent_name: 'Backend',
    });
    const plainWt = makeWorktree({
      path: '/tmp/my-repo/.worktrees/hotfix',
      agent_id: null,
      agent_name: null,
    });

    assert.equal(formatWorktreeDisplayName(mainWt), 'main (my-repo)');
    assert.equal(formatWorktreeDisplayName(agentWt), 'Backend (agent-7)');
    assert.equal(formatWorktreeDisplayName(plainWt), 'hotfix');

    assert.equal(resolveMainRepoRoot([agentWt, mainWt], '/fallback'), path.resolve('/tmp/my-repo'));
    assert.equal(resolveMainRepoRoot([agentWt], '/fallback'), path.resolve('/fallback'));
    assert.equal(resolveMainRepoRoot([agentWt], null), null);

    assert.equal(isMainWorktreeTarget(mainWt, '/tmp/my-repo'), true);
    assert.equal(
      isMainWorktreeTarget(makeWorktree({ path: '/tmp/my-repo', is_main: false }), '/tmp/my-repo'),
      true,
    );
    assert.equal(isMainWorktreeTarget(agentWt, '/tmp/my-repo'), false);
  });

  it('blocks deleting the main worktree without prompting or running git', async () => {
    const warnings: string[] = [];
    const errors: string[] = [];
    let confirmCalls = 0;
    let gitCalls = 0;

    const result = await confirmAndDeleteWorktree({
      worktree: makeWorktree({ path: '/tmp/repo', is_main: true, agent_name: null }),
      mainRepoRoot: '/tmp/repo',
      confirm: async () => {
        confirmCalls += 1;
        return true;
      },
      refresh: async () => {},
      showInfo: () => {},
      showWarning: (msg) => warnings.push(msg),
      showError: (msg) => errors.push(msg),
      execGit: async () => {
        gitCalls += 1;
        return { stdout: '', stderr: '' };
      },
      isDirectory: () => true,
    });

    assert.deepEqual(result, { status: 'blocked_main' });
    assert.equal(confirmCalls, 0);
    assert.equal(gitCalls, 0);
    assert.equal(errors.length, 0);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /main working tree/i);
  });

  it('deletes a clean worktree without --force on confirm and cancels cleanly on dismiss', async () => {
    const gitCalls: Array<{ args: string[]; cwd: string }> = [];
    const confirmPrompts: Array<{ message: string; label: string }> = [];
    const infos: string[] = [];
    let refreshCount = 0;

    const cancelled = await confirmAndDeleteWorktree({
      worktree: makeWorktree(),
      mainRepoRoot: '/tmp/repo',
      confirm: async (message, label) => {
        confirmPrompts.push({ message, label });
        return false;
      },
      refresh: async () => {
        refreshCount += 1;
      },
      showInfo: (msg) => infos.push(msg),
      showWarning: () => {},
      showError: () => {},
      execGit: async (args, cwd) => {
        gitCalls.push({ args, cwd });
        return { stdout: '', stderr: '' };
      },
      isDirectory: () => true,
    });

    assert.deepEqual(cancelled, { status: 'cancelled' });
    assert.equal(refreshCount, 0);
    assert.equal(gitCalls.length, 1);
    assert.deepEqual(gitCalls[0].args, ['status', '--porcelain=v1', '-z', '-uall']);
    assert.equal(confirmPrompts[0].label, 'Delete');

    gitCalls.length = 0;
    const deleted = await confirmAndDeleteWorktree({
      worktree: makeWorktree(),
      mainRepoRoot: '/tmp/repo',
      confirm: async () => true,
      refresh: async () => {
        refreshCount += 1;
      },
      showInfo: (msg) => infos.push(msg),
      showWarning: () => {},
      showError: () => {},
      execGit: async (args, cwd) => {
        gitCalls.push({ args, cwd });
        return { stdout: '', stderr: '' };
      },
      isDirectory: () => true,
    });

    assert.deepEqual(deleted, { status: 'deleted', forced: false });
    assert.equal(refreshCount, 1);
    assert.equal(gitCalls.length, 2);
    assert.deepEqual(gitCalls[1].args, [
      'worktree',
      'remove',
      '--',
      path.resolve('/tmp/repo/.claude/worktrees/agent-1'),
    ]);
    assert.equal(gitCalls[1].cwd, path.resolve('/tmp/repo'));
    assert.equal(infos.length, 1);
  });

  it('warns on uncommitted changes and forces removal only after confirmation', async () => {
    const gitCalls: string[][] = [];
    const prompts: Array<{ message: string; label: string }> = [];
    let refreshCount = 0;

    const cancelledDirty = await confirmAndDeleteWorktree({
      worktree: makeWorktree(),
      mainRepoRoot: '/tmp/repo',
      confirm: async (message, label) => {
        prompts.push({ message, label });
        return false;
      },
      refresh: async () => {
        refreshCount += 1;
      },
      showInfo: () => {},
      showWarning: () => {},
      showError: () => {},
      execGit: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'status') {
          return { stdout: ' M src/index.ts\0?? notes.txt\0', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
      isDirectory: () => true,
    });

    assert.deepEqual(cancelledDirty, { status: 'cancelled' });
    assert.equal(refreshCount, 0);
    assert.equal(gitCalls.length, 1);
    assert.equal(prompts[0].label, 'Force Delete');
    assert.match(prompts[0].message, /2 uncommitted changes/i);

    gitCalls.length = 0;
    const forcedDirty = await confirmAndDeleteWorktree({
      worktree: makeWorktree(),
      mainRepoRoot: '/tmp/repo',
      confirm: async () => true,
      refresh: async () => {
        refreshCount += 1;
      },
      showInfo: () => {},
      showWarning: () => {},
      showError: () => {},
      execGit: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'status') {
          return { stdout: ' M src/index.ts\0', stderr: '' };
        }
        return { stdout: '', stderr: '' };
      },
      isDirectory: () => true,
    });

    assert.deepEqual(forcedDirty, { status: 'deleted', forced: true });
    assert.equal(refreshCount, 1);
    assert.deepEqual(gitCalls[1], [
      'worktree',
      'remove',
      '--force',
      '--',
      path.resolve('/tmp/repo/.claude/worktrees/agent-1'),
    ]);
  });

  it('prompts for force deletion when a worktree becomes dirty during removal', async () => {
    const prompts: string[] = [];
    const gitCalls: string[][] = [];
    let removeAttempts = 0;

    const result = await confirmAndDeleteWorktree({
      worktree: makeWorktree(),
      mainRepoRoot: '/tmp/repo',
      confirm: async (_msg, label) => {
        prompts.push(label);
        return true;
      },
      refresh: async () => {},
      showInfo: () => {},
      showWarning: () => {},
      showError: () => {},
      execGit: async (args) => {
        gitCalls.push(args);
        if (args[0] === 'status') {
          return { stdout: '', stderr: '' };
        }
        removeAttempts += 1;
        if (removeAttempts === 1) {
          const err = Object.assign(new Error('git failed'), {
            stderr: "fatal: '/tmp/repo/.claude/worktrees/agent-1' contains modified or untracked files, use --force to delete it",
          });
          throw err;
        }
        return { stdout: '', stderr: '' };
      },
      isDirectory: () => true,
    });

    assert.deepEqual(result, { status: 'deleted', forced: true });
    assert.deepEqual(prompts, ['Delete', 'Force Delete']);
    assert.equal(gitCalls.length, 3);
    assert.equal(gitCalls[2].includes('--force'), true);
  });

  it('surfaces locked, missing, and git errors clearly without crashing', async () => {
    const lockedErrors: string[] = [];
    const lockedResult = await confirmAndDeleteWorktree({
      worktree: makeWorktree({ locked: true }),
      mainRepoRoot: '/tmp/repo',
      confirm: async () => true,
      refresh: async () => {},
      showInfo: () => {},
      showWarning: () => {},
      showError: (msg) => lockedErrors.push(msg),
      isDirectory: () => true,
    });
    assert.equal(lockedResult.status, 'error');
    if (lockedResult.status === 'error') {
      assert.equal(lockedResult.reason, 'locked');
    }
    assert.match(lockedErrors[0], /locked/i);

    const missingErrors: string[] = [];
    const missingResult = await confirmAndDeleteWorktree({
      worktree: makeWorktree(),
      mainRepoRoot: '/tmp/repo',
      confirm: async () => true,
      refresh: async () => {},
      showInfo: () => {},
      showWarning: () => {},
      showError: (msg) => missingErrors.push(msg),
      isDirectory: (p) => p === path.resolve('/tmp/repo'),
    });
    assert.equal(missingResult.status, 'error');
    if (missingResult.status === 'error') {
      assert.equal(missingResult.reason, 'missing');
    }
    assert.match(missingErrors[0], /does not exist on disk/i);

    assert.equal(
      classifyWorktreeRemoveError({ stderr: 'fatal: cannot remove a locked working tree' }).kind,
      'locked',
    );
    assert.equal(
      classifyWorktreeRemoveError({ stderr: "fatal: '/x' is not a working tree" }).kind,
      'missing',
    );
    assert.equal(
      classifyWorktreeRemoveError({ stderr: "fatal: '/x' is a main working tree" }).kind,
      'main',
    );
  });

  it('deletes clean and dirty worktrees and blocks locked/main in a real git repository', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'keera-worktree-delete-'));
    const repoDir = path.join(tmpRoot, 'repo');
    const cleanWtDir = path.join(tmpRoot, 'wt-clean');
    const dirtyWtDir = path.join(tmpRoot, 'wt-dirty');
    const lockedWtDir = path.join(tmpRoot, 'wt-locked');

    try {
      fs.mkdirSync(repoDir, { recursive: true });
      await defaultExecGit(['init', '-b', 'main'], repoDir);
      await defaultExecGit(['config', 'user.email', 'test@keera.dev'], repoDir);
      await defaultExecGit(['config', 'user.name', 'Keera Test'], repoDir);
      fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello\n', 'utf8');
      await defaultExecGit(['add', 'README.md'], repoDir);
      await defaultExecGit(['commit', '-m', 'init'], repoDir);

      await defaultExecGit(['worktree', 'add', '-b', 'wt-clean', cleanWtDir], repoDir);
      await defaultExecGit(['worktree', 'add', '-b', 'wt-dirty', dirtyWtDir], repoDir);
      await defaultExecGit(['worktree', 'add', '-b', 'wt-locked', lockedWtDir], repoDir);
      await defaultExecGit(['worktree', 'lock', lockedWtDir], repoDir);

      fs.writeFileSync(path.join(dirtyWtDir, 'untracked.txt'), 'dirty\n', 'utf8');

      const cleanCheck = await inspectWorktreeDirtyState(cleanWtDir);
      assert.deepEqual(cleanCheck, { status: 'clean', changeCount: 0 });

      const dirtyCheck = await inspectWorktreeDirtyState(dirtyWtDir);
      assert.deepEqual(dirtyCheck, { status: 'dirty', changeCount: 1 });

      let refreshes = 0;
      const cleanDelete = await confirmAndDeleteWorktree({
        worktree: makeWorktree({ path: cleanWtDir, branch: 'wt-clean', agent_name: null }),
        mainRepoRoot: repoDir,
        confirm: async (_msg, label) => {
          assert.equal(label, 'Delete');
          return true;
        },
        refresh: async () => {
          refreshes += 1;
        },
        showInfo: () => {},
        showWarning: () => {},
        showError: (msg) => assert.fail(`unexpected error: ${msg}`),
      });
      assert.deepEqual(cleanDelete, { status: 'deleted', forced: false });
      assert.equal(fs.existsSync(cleanWtDir), false);
      assert.equal(refreshes, 1);

      const dirtyRefusedWithoutForce = await removeGitWorktree(repoDir, dirtyWtDir, { force: false });
      assert.equal(dirtyRefusedWithoutForce.ok, false);
      if (!dirtyRefusedWithoutForce.ok) {
        assert.equal(dirtyRefusedWithoutForce.kind, 'dirty');
      }
      assert.equal(fs.existsSync(dirtyWtDir), true);

      const dirtyDelete = await confirmAndDeleteWorktree({
        worktree: makeWorktree({ path: dirtyWtDir, branch: 'wt-dirty', agent_name: null }),
        mainRepoRoot: repoDir,
        confirm: async (msg, label) => {
          assert.equal(label, 'Force Delete');
          assert.match(msg, /1 uncommitted change/i);
          return true;
        },
        refresh: async () => {
          refreshes += 1;
        },
        showInfo: () => {},
        showWarning: () => {},
        showError: (msg) => assert.fail(`unexpected error: ${msg}`),
      });
      assert.deepEqual(dirtyDelete, { status: 'deleted', forced: true });
      assert.equal(fs.existsSync(dirtyWtDir), false);
      assert.equal(refreshes, 2);

      const lockedErrors: string[] = [];
      const lockedDelete = await confirmAndDeleteWorktree({
        worktree: makeWorktree({ path: lockedWtDir, branch: 'wt-locked', locked: false, agent_name: null }),
        mainRepoRoot: repoDir,
        confirm: async () => true,
        refresh: async () => {},
        showInfo: () => {},
        showWarning: () => {},
        showError: (msg) => lockedErrors.push(msg),
      });
      assert.equal(lockedDelete.status, 'error');
      if (lockedDelete.status === 'error') {
        assert.equal(lockedDelete.reason, 'locked');
      }
      assert.equal(fs.existsSync(lockedWtDir), true);
      assert.match(lockedErrors[0], /locked/i);

      await defaultExecGit(['worktree', 'unlock', lockedWtDir], repoDir);
      await defaultExecGit(['worktree', 'remove', '--force', lockedWtDir], repoDir);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('registers keera.deleteWorktree command and menus only for non-main worktrees in package.json', () => {
    const manifestPath = path.resolve(process.cwd(), 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; title: string; category?: string; icon?: string }>;
        menus: {
          'view/item/context': Array<{ command: string; when: string; group: string }>;
        };
      };
    };

    const deleteCmd = manifest.contributes.commands.find(
      (cmd) => cmd.command === DELETE_WORKTREE_COMMAND,
    );
    assert.ok(deleteCmd, 'package.json must declare keera.deleteWorktree');
    assert.equal(deleteCmd.title, 'Delete Worktree');
    assert.equal(deleteCmd.category, 'Keera');
    assert.equal(deleteCmd.icon, '$(trash)');

    const itemMenus = manifest.contributes.menus['view/item/context'];
    const deleteMenus = itemMenus.filter((entry) => entry.command === DELETE_WORKTREE_COMMAND);
    assert.ok(
      deleteMenus.some(
        (entry) =>
          entry.group.startsWith('inline') &&
          entry.when.includes('keera.worktreesView') &&
          entry.when.includes(`viewItem == ${WORKTREE_CONTEXT_VALUE}`) &&
          !entry.when.includes(MAIN_WORKTREE_CONTEXT_VALUE),
      ),
      'inline delete worktree button must be shown only on non-main worktrees',
    );
    assert.ok(
      deleteMenus.some(
        (entry) =>
          entry.group.startsWith('1_manage') &&
          entry.when.includes('keera.worktreesView') &&
          entry.when.includes(`viewItem == ${WORKTREE_CONTEXT_VALUE}`) &&
          !entry.when.includes(MAIN_WORKTREE_CONTEXT_VALUE),
      ),
      'context menu delete worktree action must be shown only on non-main worktrees',
    );

    const openMenu = itemMenus.find((entry) => entry.command === 'keera.openWorktree');
    assert.ok(openMenu, 'package.json must retain keera.openWorktree menu');
    assert.ok(
      openMenu.when.includes(WORKTREE_CONTEXT_VALUE) &&
        openMenu.when.includes(MAIN_WORKTREE_CONTEXT_VALUE),
      'open worktree must remain available on both main and secondary worktrees',
    );
  });
});


