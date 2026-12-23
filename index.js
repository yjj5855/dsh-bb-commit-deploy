// 宿主侧：注册 commit_and_deploy 工具 + 供侧边栏面板使用的 HTTP 路由（/api/commit-deploy/*）。
// 路由经 dsh-client-connection 的精确 Fetch 路由承载：仅 owner 浏览器（本机 GUI）可达，
// 无需额外鉴权。项目配置存 ~/.dsh/commit-deploy-projects.json；运行日志以 SSE 推送。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { runCommitDeploy } from './lib/core.js';
import { createLlmCommitMessage, COMMIT_PROMPT_SECTION } from './lib/llm.js';
import { listJenkinsJobs, generatePreviewQrcode } from './lib/deploy.js';
import { isGitRepo } from './lib/git.js';
import { loadStore, saveStore, normalizeWorkspace, getWorkspaceProjects, upsertProject, removeProject } from './lib/projects.js';
import { createRunManager } from './lib/runs.js';
import { showRunNotice } from './lib/notify.js';

export const inject = ['tools', 'connection', 'systemPrompt'];

const API_BASE = '/api/commit-deploy';
const TOOL_TIMEOUT_MS = 32 * 60 * 1000; // 覆盖提交 + 部署（Jenkins 构建最长 30 分钟）
const RESULT_OUTPUT_TAIL = 4000; // 工具结果里保留的部署输出尾部长度
const BODY_LIMIT = 256 * 1024; // 路由请求体上限

function tail(text, max) {
  if (!text) return '';
  return text.length > max ? text.slice(-max) : text;
}

function formatDuration(ms) {
  if (ms == null) return '';
  if (ms < 1000) return `${ms} 毫秒`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} 秒`;
  const m = Math.floor(s / 60);
  return `${m} 分 ${Math.round(s % 60)} 秒`;
}

// 把工具执行结果渲染成给 agent/用户看的文本。
function formatResult(value) {
  const lines = [];
  lines.push(value && value.summary ? value.summary : value && value.ok ? '完成' : '失败');
  const d = value && value.deploy;
  if (d) {
    const kind = d.type === 'miniprogram' ? '小程序' : 'Web';
    if (d.skipped) {
      lines.push(`部署（${kind}）：已跳过 — ${d.reason || '未知原因'}`);
      if (Array.isArray(d.availableJobs) && d.availableJobs.length) {
        lines.push(`可用 Jenkins 任务：${d.availableJobs.join('、')}`);
      }
    } else {
      let line = `部署（${kind}）：${d.ok ? '成功' : '失败'}`;
      if (d.durationMs != null) line += ` · ${formatDuration(d.durationMs)}`;
      if (d.target) line += ` · 目标 ${d.target}`;
      if (d.type === 'miniprogram') {
        if (d.env === 'prod') {
          line += ' · 正式环境';
          if (d.tag) line += ` · tag ${d.tag}`;
          if (d.uploadVersion) line += `（版本 ${d.uploadVersion}）`;
          if (d.tagError) line += ' · 打 tag 失败';
        } else {
          line += ' · 测试环境';
        }
      }
      lines.push(line);
      if (!d.ok && d.error) lines.push(`部署错误：${d.error}`);
      if (d.output) lines.push(`部署输出（尾部）：\n${tail(d.output, RESULT_OUTPUT_TAIL)}`);
    }
  }
  if (value && Array.isArray(value.notes) && value.notes.length) {
    lines.push(`备注：${value.notes.join('；')}`);
  }
  return lines.join('\n');
}

// JSON 响应。
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

// 读取并解析路由请求体（限长）。
async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > BODY_LIMIT) throw new Error('请求体过大');
  return text ? JSON.parse(text) : {};
}

// 注册 HTTP 路由。deps: { projects 存取的闭包、runs、host 工具复用 }
function registerRoutes(ctx, deps) {
  const { runs, load, persist, messageGenerator } = deps;
  const register = ctx.connection.fetch.register.bind(ctx.connection.fetch);

  // GET /projects — 当前工作区的项目列表（workspace 查询参数）+ legacy 全局配置（v1 迁移）。
  register({
    path: `${API_BASE}/projects`,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      const url = new URL(request.url);
      const workspace = normalizeWorkspace(url.searchParams.get('workspace') || '');
      const store = load();
      return jsonResponse({
        ok: store.ok,
        workspace,
        projects: getWorkspaceProjects(store, workspace),
        legacy: store.legacy,
        file: store.file,
        error: store.error || undefined,
      });
    },
  });

  // POST /projects/save — 新增/更新项目配置。
  register({
    path: `${API_BASE}/projects/save`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400);
      }
      const incoming = body && body.project;
      if (!incoming || typeof incoming !== 'object' || typeof incoming.path !== 'string' || !incoming.path.trim()) {
        return jsonResponse({ ok: false, error: '缺少项目路径' }, 400);
      }
      const workspace = normalizeWorkspace(body.workspace);
      if (!workspace) {
        return jsonResponse({ ok: false, error: '无法确定当前工作区，项目配置需按工作区保存' }, 400);
      }
      const path = incoming.path.trim();
      const exists = await isGitRepo(path);
      if (!exists) {
        return jsonResponse({ ok: false, error: `「${path}」不是有效的 git 仓库路径` }, 400);
      }
      const store = load();
      const current = getWorkspaceProjects(store, workspace).slice();
      const { projects, project, error } = upsertProject(current, { ...incoming, path });
      if (error) return jsonResponse({ ok: false, error }, 400);
      store.workspaces[workspace] = projects;
      try {
        persist(store);
      } catch (e) {
        return jsonResponse({ ok: false, error: `保存项目配置失败：${e.message}` }, 500);
      }
      return jsonResponse({ ok: true, projects, project, file: store.file });
    },
  });

  // POST /projects/delete — 删除项目配置。
  register({
    path: `${API_BASE}/projects/delete`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400);
      }
      const workspace = normalizeWorkspace(body.workspace);
      if (!workspace) {
        return jsonResponse({ ok: false, error: '无法确定当前工作区' }, 400);
      }
      const store = load();
      const current = getWorkspaceProjects(store, workspace).slice();
      const { projects, removed, error } = removeProject(current, typeof body.id === 'string' ? body.id : '');
      if (!removed) return jsonResponse({ ok: false, error: error || '项目不存在' }, 404);
      store.workspaces[workspace] = projects;
      try {
        persist(store);
      } catch (e) {
        return jsonResponse({ ok: false, error: `保存项目配置失败：${e.message}` }, 500);
      }
      return jsonResponse({ ok: true, projects, file: store.file });
    },
  });

  // POST /projects/import — 把 legacy 全局配置移入当前工作区（按路径去重，可重复执行）。
  register({
    path: `${API_BASE}/projects/import`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400);
      }
      const workspace = normalizeWorkspace(body.workspace);
      if (!workspace) {
        return jsonResponse({ ok: false, error: '无法确定当前工作区' }, 400);
      }
      const store = load();
      if (!store.legacy.length) {
        return jsonResponse({ ok: true, projects: getWorkspaceProjects(store, workspace), imported: 0, file: store.file });
      }
      const list = getWorkspaceProjects(store, workspace).slice();
      let imported = 0;
      for (const p of store.legacy) {
        const res = upsertProject(list, p);
        if (!res.error) imported += 1;
      }
      store.workspaces[workspace] = list;
      store.legacy = [];
      try {
        persist(store);
      } catch (e) {
        return jsonResponse({ ok: false, error: `保存项目配置失败：${e.message}` }, 500);
      }
      return jsonResponse({ ok: true, projects: list, imported, file: store.file });
    },
  });

  // GET /jenkins-jobs — 「Jenkins 构建」任务列表。
  register({
    path: `${API_BASE}/jenkins-jobs`,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch() {
      const { jobs, error } = listJenkinsJobs();
      return jsonResponse({ ok: !error || jobs.length > 0, jobs, error: error || undefined });
    },
  });

  // GET /runs — 最近运行列表（可选 workspace 过滤）。
  register({
    path: `${API_BASE}/runs`,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      const url = new URL(request.url);
      const workspace = normalizeWorkspace(url.searchParams.get('workspace') || '');
      let list = runs.list();
      if (workspace) list = list.filter((r) => (r.workspace || '') === workspace);
      return jsonResponse({ ok: true, runs: list });
    },
  });

  // POST /run — 启动一次「提交（+推送）+部署」运行。
  register({
    path: `${API_BASE}/run`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400);
      }
      const store = load();
      const workspace = normalizeWorkspace(body.workspace);
      const project = workspace
        ? getWorkspaceProjects(store, workspace).find((p) => p.id === body.id)
        : null;
      if (!project) return jsonResponse({ ok: false, error: '项目不存在' }, 404);
      if (runs.hasRunning(project.id)) {
        return jsonResponse({ ok: false, error: '该项目已有运行中的任务，请等待完成或先取消' }, 409);
      }
      // 部署信息按环境分别设置（v3）：校验该环境已启用，推送/任务从对应环境配置解析。
      const env = body.env === 'prod' ? 'prod' : 'test';
      const dep = (project.deployments && project.deployments[env]) || null;
      if (!dep || dep.enabled === false) {
        return jsonResponse({ ok: false, error: `该项目未启用${env === 'prod' ? '正式' : '测试'}环境部署，请先在设置中开启` }, 400);
      }
      const options = {
        commitMessage: typeof body.commitMessage === 'string' && body.commitMessage.trim() ? body.commitMessage : undefined,
        push: typeof body.push === 'boolean' ? body.push : dep.push === true,
        deploy: typeof body.deploy === 'boolean' ? body.deploy : true,
        env,
        jenkinsJob: (project.deployments && project.deployments.test && project.deployments.test.jenkinsJob) || null,
      };
      const run = runs.createRun({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        workspace,
        env,
        options,
      });
      startRun(run, project, options, { messageGenerator });
      return jsonResponse({ ok: true, runId: run.id });
    },
  });

  // POST /run/cancel — 取消运行中的任务。
  register({
    path: `${API_BASE}/run/cancel`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400);
      }
      const cancelled = runs.cancel(typeof body.runId === 'string' ? body.runId : '');
      return jsonResponse({ ok: true, cancelled });
    },
  });

  // POST /preview-qrcode — 生成小程序预览二维码（发给他人扫码测试开发版）。
  register({
    path: `${API_BASE}/preview-qrcode`,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let body;
      try {
        body = await readJsonBody(request);
      } catch {
        return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400);
      }
      const id = typeof body.id === 'string' ? body.id : '';
      const workspace = normalizeWorkspace(typeof body.workspace === 'string' ? body.workspace : '');
      if (!id || !workspace) {
        return jsonResponse({ ok: false, error: '缺少项目参数' }, 400);
      }
      const store = load();
      const project = getWorkspaceProjects(store, workspace).find((p) => p.id === id);
      if (!project) return jsonResponse({ ok: false, error: '项目不存在' }, 404);
      if (project.type === 'web') return jsonResponse({ ok: false, error: '预览二维码仅支持小程序项目' }, 400);
      try {
        const res = await generatePreviewQrcode({ workspace: project.path });
        if (!res.ok) return jsonResponse({ ok: false, error: res.error || '预览二维码生成失败' }, 500);
        return jsonResponse({ ok: true, image: res.image, mime: res.mime, dist: res.dist });
      } catch (e) {
        return jsonResponse({ ok: false, error: `生成预览二维码出错：${e.message}` }, 500);
      }
    },
  });

  // GET /stream?id=<runId> — SSE 日志流：先回放历史行，再实时推送，终态后关闭。
  register({
    path: `${API_BASE}/stream`,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      const url = new URL(request.url);
      const runId = url.searchParams.get('id') || '';
      const run = runs.get(runId);
      if (!run) return jsonResponse({ ok: false, error: '运行记录不存在' }, 404);
      const encoder = new TextEncoder();
      let unsubscribe = () => {};
      let closed = false;
      const stream = new ReadableStream({
        start(controller) {
          const send = (event) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            } catch {
              closed = true;
            }
          };
          unsubscribe = runs.subscribe(runId, (event) => {
            send(event);
            if (event.type === 'status') {
              closed = true;
              try {
                controller.close();
              } catch {
                // ignore
              }
            }
          });
          const heartbeat = setInterval(() => {
            if (closed) {
              clearInterval(heartbeat);
              return;
            }
            try {
              controller.enqueue(encoder.encode(': ping\n\n'));
            } catch {
              clearInterval(heartbeat);
            }
          }, 15000);
        },
        cancel() {
          closed = true;
          unsubscribe();
        },
      });
      return new Response(stream, {
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
        },
      });
    },
  });
}

// 异步执行一次运行并回写状态/日志。deps 携带 messageGenerator（LLM 生成器或 null）。
function startRun(run, project, options, deps) {
  (async () => {
    try {
      const result = await runCommitDeploy({
        projectPath: project.path,
        commitMessage: options.commitMessage,
        messageGenerator: deps.messageGenerator,
        push: options.push,
        deploy: options.deploy,
        projectType: project.type,
        jenkinsJob: options.jenkinsJob,
        env: options.env,
        onLog: (line) => run.log(line),
        signal: run.controller.signal,
      });
      if (result.aborted || run.controller.signal.aborted) {
        run.finish('cancelled', { summary: result.summary || '已取消' });
      } else {
        const status = result.ok ? 'success' : 'failed';
        run.finish(status, { summary: result.summary, result });
        // 终态弹系统通知（成功/失败才弹；取消是用户自己的操作，不打扰）。
        showRunNotice({
          projectName: run.projectName,
          status,
          summary: result.summary,
          error: !result.ok && result.deploy && result.deploy.ok === false ? result.deploy.error : undefined,
        });
      }
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      run.log(`运行异常：${message}`);
      const status = run.controller.signal.aborted ? 'cancelled' : 'failed';
      run.finish(status, { summary: '运行异常', error: message });
      if (status === 'failed') {
        showRunNotice({ projectName: run.projectName, status, summary: '运行异常', error: message });
      }
    }
  })();
}

export function apply(ctx) {
  // 方案 1：LLM 生成提交信息（宿主缺少 llm/agentDefaultModel 服务时为 null，自动降级兜底信息）。
  const messageGenerator = createLlmCommitMessage(ctx);
  // 方案 2：把提交规范注入 agent 系统提示词（order 9500：DELIVERABLE_FILE_REFERENCES 之后、STRUCTURED_OUTPUT 之前；
  // interpolate:false 保留文本中的字面花括号/反引号，避免被当作提示词变量插值）。
  ctx.systemPrompt.section({
    name: 'commit-deploy:git-commit-conventions',
    order: 9500,
    text: COMMIT_PROMPT_SECTION,
    interpolate: false,
  });

  // ---- 工具（agent 侧，保留）----
  ctx.tools.register(
    defineTool({
      name: 'commit_and_deploy',
      description:
        '提交代码并部署到测试环境（整合 git 提交与测试环境部署）。' +
        '先用中文提交信息把改动提交到 git（遵循 chinese-git-commit 规范：信息写入 .git/COMMIT_MSG_CN.txt 后用 git commit -F 提交），' +
        '再按项目类型部署：Web 项目通过桌面「Jenkins 构建」选择任务部署测试环境；小程序项目通过 HBuilderX 编译后运行到微信开发者工具查看测试，' +
        'env=prod（正式环境，仅小程序）时按顺序执行：HBuilderX 编译到微信开发者工具 → 微信开发者工具 CLI 上传代码包 → 上传成功后打 tag（YYMMDD.HHmm）并推送；上传失败不打 tag。' +
        '可只提交不部署（deploy=false）。Web 项目部署前会自动先推送到远程（远程服务器需拉取最新代码再构建），推送失败将跳过部署。',
      parameters: {
        projectPath: {
          type: 'string',
          description: '项目目录的绝对路径（git 仓库根目录）。',
          required: true,
        },
        commitMessage: {
          type: 'string',
          description:
            '中文提交信息，遵循 chinese-git-commit 格式（英文类型前缀标题 + 按页面分组的正文，每点以「- 修复/新增/删除/优化/调整」开头，结尾 Co-Authored-By 标签）。留空则用 LLM 按改动内容生成（不可用时退化为按改动文件生成的兜底信息）。',
        },
        push: {
          type: 'boolean',
          description: '提交后是否推送到远程（git push）。默认 false，只提交不推送；Web 项目且 deploy=true 时会自动开启推送。',
          default: false,
        },
        deploy: {
          type: 'boolean',
          description: '提交后是否部署到测试环境。默认 true；设为 false 则只提交不部署。Web 项目部署依赖远程最新代码，会自动先推送。',
          default: true,
        },
        projectType: {
          type: 'string',
          enum: ['web', 'miniprogram'],
          description:
            '项目类型。留空则自动检测：含 pages.json/manifest.json/project.config.json 判为小程序，否则为 Web。',
        },
        jenkinsJob: {
          type: 'string',
          description:
            'Web 项目部署用的 Jenkins 构建任务（显示名或 job_name）。留空则按项目名/包名自动匹配；无法匹配时会返回可用任务列表供选择。',
        },
        env: {
          type: 'string',
          enum: ['test', 'prod'],
          description: '小程序部署环境：test（编译运行到微信开发者工具，默认）/ prod（编译到微信开发者工具 → 上传代码包 → 上传成功后打 tag）。Web 项目不区分环境（prod 会跳过部署）。',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          description: 'commit_and_deploy 的执行结果，含 commit 与 deploy 两个子结果及整体 ok/summary。',
        },
        render(args, value) {
          return [{ type: 'text', text: formatResult(value) }];
        },
      },
      timeoutMs: TOOL_TIMEOUT_MS,
      async execute(args) {
        return runCommitDeploy({
          projectPath: args.projectPath,
          commitMessage: args.commitMessage,
          messageGenerator,
          push: args.push === true,
          deploy: args.deploy !== false,
          projectType: args.projectType,
          jenkinsJob: args.jenkinsJob,
          env: args.env === 'prod' ? 'prod' : 'test',
        });
      },
    }),
  );

  // ---- 面板 HTTP 路由 ----
  const runs = createRunManager();
  // 每次请求都从磁盘读取项目配置（面板编辑即生效，无需重启）。
  const load = () => loadStore();
  const persist = (store) => saveStore(store);
  registerRoutes(ctx, { runs, load, persist, messageGenerator });
}
