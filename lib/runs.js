// 运行登记：内存中保留最近若干次「提交+部署」运行，含日志行、状态、取消控制。
// SSE 订阅者实时接收日志行与终态事件。
import { randomUUID } from 'node:crypto';

const MAX_RUNS = 12; // 最多保留的运行数
const MAX_LINES = 4000; // 单个运行最多保留的日志行数

export function createRunManager() {
  /** @type {Map<string, Run>} */
  const runs = new Map();
  /** @type {Map<string, Set<Function>>} runId -> 订阅者 */
  const subscribers = new Map();

  function emit(run, event) {
    const set = subscribers.get(run.id);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(event);
      } catch {
        // 订阅者异常不影响其他订阅者与运行
      }
    }
  }

  function createRun({ projectId, projectName, projectPath, workspace, env, options }) {
    let seqCounter = 0;
    const run = {
      id: randomUUID(),
      projectId,
      projectName,
      projectPath,
      workspace: workspace || '',
      env: env === 'prod' ? 'prod' : 'test', // 部署环境：测试 / 正式
      options: options || {},
      status: 'running', // running | success | failed | cancelled
      startedAt: Date.now(),
      finishedAt: null,
      lines: [],
      summary: '',
      result: null,
      error: null,
      controller: new AbortController(),
      log(line) {
        if (run.status !== 'running') return;
        const seq = ++seqCounter;
        const t = Date.now();
        run.lines.push({ t, seq, text: String(line) });
        if (run.lines.length > MAX_LINES) run.lines.splice(0, run.lines.length - MAX_LINES);
        emit(run, { type: 'line', seq, t, text: String(line) });
      },
      finish(status, { summary, result, error } = {}) {
        if (run.status !== 'running') return;
        run.status = status;
        run.finishedAt = Date.now();
        if (summary) run.summary = summary;
        if (result !== undefined) run.result = result;
        if (error) run.error = error;
        emit(run, { type: 'status', status: run.status, summary: run.summary, error: run.error });
      },
    };
    runs.set(run.id, run);
    // 超出上限时淘汰最旧的已结束运行。
    if (runs.size > MAX_RUNS) {
      const finished = [...runs.values()].filter((r) => r.status !== 'running').sort((a, b) => a.startedAt - b.startedAt);
      while (runs.size > MAX_RUNS && finished.length > 0) {
        const victim = finished.shift();
        runs.delete(victim.id);
        subscribers.delete(victim.id);
      }
    }
    return run;
  }

  function get(id) {
    return runs.get(id) || null;
  }

  function list() {
    return [...runs.values()].sort((a, b) => b.startedAt - a.startedAt).map((r) => ({
      id: r.id,
      projectId: r.projectId,
      projectName: r.projectName,
      projectPath: r.projectPath,
      workspace: r.workspace || '',
      env: r.env,
      status: r.status,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      lineCount: r.lines.length,
      summary: r.summary,
      error: r.error,
    }));
  }

  function hasRunning(projectId) {
    return [...runs.values()].some((r) => r.projectId === projectId && r.status === 'running');
  }

  function cancel(id) {
    const run = runs.get(id);
    if (!run || run.status !== 'running' || run.controller.signal.aborted) return false;
    run.log('收到取消指令，正在终止子进程…');
    run.controller.abort();
    return true;
  }

  // 订阅运行事件；返回退订函数。若运行已结束，立即回放全部日志与终态。
  function subscribe(id, fn) {
    const run = runs.get(id);
    if (!run) return () => {};
    let set = subscribers.get(id);
    if (!set) {
      set = new Set();
      subscribers.set(id, set);
    }
    set.add(fn);
    // 回放历史（供中途接入的订阅者）。
    for (const line of run.lines) fn({ type: 'line', seq: line.seq, t: line.t, text: line.text });
    if (run.status !== 'running') {
      fn({ type: 'status', status: run.status, summary: run.summary, error: run.error });
    }
    return () => {
      const s = subscribers.get(id);
      if (!s) return;
      s.delete(fn);
      if (s.size === 0) subscribers.delete(id);
    };
  }

  return { createRun, get, list, hasRunning, cancel, subscribe };
}
