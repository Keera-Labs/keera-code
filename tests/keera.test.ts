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
  isAlreadyActiveSingleFolderWorkspace,
  OPEN_FOLDER_SAME_WINDOW_OPTIONS,
  SWITCH_AGENT_WORKSPACE_COMMAND,
  switchCurrentWorkspaceToAgent,
} from '../src/agentWorkspace';
import {
  buildEngineeringManagerItem,
  ENGINEERING_MANAGER_CONTEXT_VALUE,
  ENGINEERING_MANAGER_VIEW_ID,
  OPEN_ENGINEERING_MANAGER_COMMAND,
} from '../src/engineeringManager';
import { KeeraApiError, KeeraClient } from '../src/keeraClient';
import {
  filterSidebarProjects,
  isProjectHidden,
  mergeProjectVisibility,
} from '../src/projectFilter';
import {
  KeeraProject,
  KeeraWorktree,
  normalizeAgent,
  normalizeQuestion,
  normalizeTask,
} from '../src/types';
import { buildWebSocketUrl, isLoopbackHost, validateServerUrl } from '../src/urlUtils';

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

  it('registers inline browse-files, open-folder, and delete actions on keeraAgent in package.json', () => {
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
    assert.equal(commandsById.get('keera.browseAgentFiles')?.icon, '$(files)');
    assert.equal(commandsById.get('keera.openAgentFolder')?.icon, '$(folder-opened)');
    assert.equal(commandsById.get('keera.deleteAgent')?.icon, '$(trash)');

    const inlineAgentMenus = manifest.contributes.menus['view/item/context']
      .filter(
        (entry) =>
          entry.when === 'view == keera.agentsView && viewItem == keeraAgent' &&
          entry.group.startsWith('inline'),
      )
      .map((entry) => entry.command);

    assert.ok(inlineAgentMenus.includes('keera.browseAgentFiles'));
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
