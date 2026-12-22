// git 操作：spawn 流式执行，支持逐块输出回调（onOutput）与取消（signal）。
import { spawn } from 'node:child_process';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';

const MSG_BASENAME = 'COMMIT_MSG_CN.txt';
const MAX_OUTPUT = 16 * 1024 * 1024; // 单路输出收集上限（与旧版 maxBuffer 一致）

// 在指定目录运行 git 命令；永不抛错，统一返回 { ok, stdout, stderr, error, aborted }。
// opts.onOutput(stream, chunk)：stdout/stderr 原始数据块回调（用于日志流）。
// opts.signal：AbortSignal；中止时终止子进程并返回 aborted: true。
function git(cwd, args, opts = {}) {
  const { onOutput, signal } = opts;
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    if (signal && signal.aborted) {
      done({ ok: false, stdout: '', stderr: '', error: '已取消', aborted: true });
      return;
    }
    let child;
    try {
      child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      done({ ok: false, stdout: '', stderr: '', error: e.message || String(e) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let aborted = false;
    const append = (stream, chunk) => {
      try {
        if (stream === 'stdout') {
          stdout += chunk;
          if (stdout.length > MAX_OUTPUT) stdout = stdout.slice(-MAX_OUTPUT);
        } else {
          stderr += chunk;
          if (stderr.length > MAX_OUTPUT) stderr = stderr.slice(-MAX_OUTPUT);
        }
        if (onOutput) onOutput(stream, chunk);
      } catch {
        // 输出回调异常不影响进程
      }
    };
    child.stdout.on('data', (c) => append('stdout', c));
    child.stderr.on('data', (c) => append('stderr', c));
    const killChild = (sig) => {
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    };
    const onAbort = () => {
      aborted = true;
      killChild('SIGTERM');
      setTimeout(() => {
        try {
          if (!child.killed) killChild('SIGKILL');
        } catch {
          // ignore
        }
      }, 3000);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      const message = err && err.code === 'ENOENT' ? '找不到 git 可执行文件' : err ? err.message : String(err);
      done({ ok: false, stdout, stderr, error: message, aborted });
    });
    child.on('close', (code, sig) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (aborted) {
        done({ ok: false, stdout, stderr, error: '已取消', aborted: true });
        return;
      }
      done({
        ok: code === 0,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        // porcelain 等格式依赖前导空格（如「 M path」），trim 会破坏解析；原始输出单独保留。
        rawStdout: stdout,
        rawStderr: stderr,
        error: code === 0 ? null : `git ${args[0]} 退出码 ${code}${sig ? `（${sig}）` : ''}`,
      });
    });
  });
}

// 是否是 git 工作区。
export async function isGitRepo(cwd, opts) {
  const res = await git(cwd, ['rev-parse', '--is-inside-work-tree'], opts);
  return res.ok && res.stdout === 'true';
}

// 是否有未提交改动（含已暂存/未暂存/未跟踪）。
export async function hasChanges(cwd, opts) {
  const res = await git(cwd, ['status', '--porcelain'], opts);
  return res.ok && res.stdout.length > 0;
}

// 改动文件列表（去掉状态前缀）。
export async function changedFiles(cwd, opts) {
  const res = await git(cwd, ['status', '--porcelain'], opts);
  if (!res.ok) return [];
  return (res.rawStdout || res.stdout)
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => line.slice(3).trim());
}

// 供提交信息生成使用的改动内容：HEAD diff（已暂存 + 未暂存）+ 未跟踪文件列表。
// 新仓库首次提交没有 HEAD 时 diff 为空，仅剩未跟踪列表；调用方自行降级。
export async function diffForMessage(cwd, opts) {
  const res = await git(cwd, ['diff', 'HEAD'], opts);
  let diff = res.ok ? res.stdout : '';
  const status = await git(cwd, ['status', '--porcelain'], opts);
  if (status.ok && (status.rawStdout || status.stdout)) {
    const untracked = (status.rawStdout || status.stdout)
      .split('\n')
      .filter((line) => line.startsWith('??'))
      .map((line) => line.slice(3).trim());
    if (untracked.length) {
      diff += `${diff ? '\n\n' : ''}未跟踪文件:\n${untracked.map((f) => `- ${f}`).join('\n')}`;
    }
  }
  return diff;
}

// 当前分支名。
export async function currentBranch(cwd, opts) {
  const res = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], opts);
  return res.ok ? res.stdout : '';
}

// 生成兜底提交信息（当调用方未提供中文提交信息时使用）。
// 按 chinese-git-commit 规范组织：标题动词开头；正文按页面/目录分组——
// 分组名单独成行（不加「- 」前缀），变更点以「- 更新」开头，组间空行分隔。
export function defaultCommitMessage(files) {
  if (!files || files.length === 0) return '更新项目文件';
  const names = files.slice(0, 5).map((f) => f.split('/').pop());
  const more = files.length > 5 ? ` 等 ${files.length} 个文件` : '';
  const lines = [`更新 ${names.join('、')}${more}`, ''];
  const groups = new Map();
  for (const f of files) {
    const idx = f.lastIndexOf('/');
    const dir = idx > 0 ? f.slice(0, idx) : '根目录';
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(idx > 0 ? f.slice(idx + 1) : f);
  }
  for (const [dir, list] of groups) {
    lines.push(dir);
    for (const n of list) lines.push(`- 更新 ${n}`);
    lines.push('');
  }
  lines.pop(); // 去掉末尾空行
  return lines.join('\n');
}

// 提交：按 chinese-git-commit 规范，把中文提交信息写入 .git/COMMIT_MSG_CN.txt，
// 用 git commit -F 读取该文件提交，完成后删除临时信息文件。
export async function commit(cwd, message, opts) {
  if (!(await hasChanges(cwd, opts))) {
    return { committed: false, reason: '没有需要提交的改动' };
  }
  const addRes = await git(cwd, ['add', '-A'], opts);
  if (!addRes.ok) {
    if (addRes.aborted) return { committed: false, aborted: true, error: '已取消' };
    return { committed: false, error: `git add 失败：${addRes.stderr || addRes.error}` };
  }
  const msgPath = join(cwd, '.git', MSG_BASENAME);
  try {
    await writeFile(msgPath, message, 'utf8');
  } catch (e) {
    return { committed: false, error: `写入提交信息文件失败：${e.message}` };
  }
  try {
    const commitRes = await git(cwd, ['commit', '-F', join('.git', MSG_BASENAME)], opts);
    if (commitRes.aborted) return { committed: false, aborted: true, error: '已取消' };
    if (!commitRes.ok) {
      return { committed: false, error: `git commit 失败：${commitRes.stderr || commitRes.error}` };
    }
    return {
      committed: true,
      output: commitRes.stdout || commitRes.stderr,
      branch: await currentBranch(cwd, opts),
    };
  } finally {
    try {
      await unlink(msgPath);
    } catch {
      // 清理失败不影响提交结果
    }
  }
}

// 推送到远程。
export async function push(cwd, opts) {
  const res = await git(cwd, ['push'], opts);
  if (res.aborted) return { ok: false, aborted: true, error: '已取消' };
  if (res.ok) return { ok: true, output: res.stdout || res.stderr };
  return { ok: false, error: res.stderr || res.error };
}

// 打 tag：在当前 HEAD 上创建 tag；opts.pushTag 为 true 时推送 tag 到远程（git push origin <tag>）。
// tag 已存在（如同分钟重复运行）时 git tag 失败，返回错误由调用方处理：
// 正式环境流程在上传成功后才打 tag，打 tag 失败仅告警，不影响已完成的上传。
export async function createTag(cwd, tag, opts = {}) {
  const { pushTag = false, onOutput, signal } = opts;
  if (!tag) return { ok: false, error: 'tag 名不能为空' };
  const tagRes = await git(cwd, ['tag', tag], { onOutput, signal });
  if (tagRes.aborted) return { ok: false, aborted: true, error: '已取消', tag };
  if (!tagRes.ok) {
    return { ok: false, error: `git tag 失败：${tagRes.stderr || tagRes.error}`, tag };
  }
  if (pushTag) {
    const pushRes = await git(cwd, ['push', 'origin', tag], { onOutput, signal });
    if (pushRes.aborted) return { ok: false, aborted: true, error: '已取消', tag };
    if (!pushRes.ok) {
      return { ok: false, error: `git push origin ${tag} 失败：${pushRes.stderr || pushRes.error}`, tag };
    }
  }
  return { ok: true, tag, pushed: pushTag };
}
