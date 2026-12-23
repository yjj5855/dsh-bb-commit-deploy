// 部署层：Web 项目走桌面「Jenkins 构建」，小程序项目走 HBuilderX CLI 编译并运行到微信。
// 只依赖 node:child_process 与配置文件，不依赖 DSH 运行时。
import { existsSync, readFileSync, copyFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, basename, sep, dirname } from 'node:path';
import { spawn } from 'node:child_process';

// 「Jenkins 构建」CLI 与配置路径（默认 ~/jenkins-remote-build，可用环境变量覆盖）。
const HOME = homedir();
const JENKINS_GUI_PATHS = [
  process.env.JENKINS_GUI_PATH || process.env.WECOM_JENKINS_GUI,
  join(HOME, 'jenkins-remote-build/Jenkins 构建.app/Contents/MacOS/jenkins-build-gui'),
  '/Applications/Jenkins 构建.app/Contents/MacOS/jenkins-gui',
].filter(Boolean);
const JENKINS_CONFIG_PATHS = [
  process.env.JENKINS_GUI_CONFIG,
  join(HOME, 'jenkins-remote-build/settings.json'),
  join(HOME, 'jenkins-remote-build/Jenkins 构建.app/Contents/Resources/settings.json'),
  join(HOME, 'Library/Application Support/Jenkins构建/settings.json'),
  join(HOME, 'Library/Application Support/jenkins-gui/settings.json'),
].filter(Boolean);
const JENKINS_JOB_FIELD_KEYS = ['job_name', 'jobName', 'name'];

// HBuilderX CLI 路径。
const HBUILDERX_CLI_PATHS = [
  process.env.HBUILDERX_CLI || process.env.WECOM_HBUILDERX_CLI,
  '/Applications/HBuilderX.app/Contents/MacOS/cli',
].filter(Boolean);

// 微信开发者工具 CLI 路径（正式环境上传代码包用）。
const WECHAT_CLI_PATHS = [
  process.env.WECHAT_DEVTOOLS_CLI,
  '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
].filter(Boolean);

const DEPLOY_TIMEOUT_MS = 30 * 60 * 1000; // Jenkins 构建最长 30 分钟
const MINIPROGRAM_TIMEOUT_MS = 10 * 60 * 1000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000; // 微信开发者工具上传代码包超时
const PREVIEW_QR_TIMEOUT_MS = 3 * 60 * 1000; // 生成预览二维码超时（含微信开发者工具冷启动）
// 小程序编译产物候选目录(uni-app 约定)与完成判据文件:
// `cli launch` 为监听模式,编译完成后 CLI 不会自行退出;以「产物在运行开始后写入并稳定」
// 为完成判据,随后终止 CLI(HBuilderX 检测到客户端断开会自动结束编译会话)。
const MP_DIST_CANDIDATES = ['unpackage/dist/dev/mp-weixin', 'dist/dev/mp-weixin', 'unpackage/dist/build/mp-weixin'];
const MP_ARTIFACT_FILES = ['app.json', 'app.js', 'common/vendor.js'];
// HBuilderX CLI 输出中的失败标记:编译失败关键字;另含 HBuilderX 未启动时的启动失败提示
// (该场景 CLI 打印提示后以退出码 0 退出,需配合下方「自然退出校验」才能避免误判成功)。
const HBUILDERX_FAIL_PATTERN = /编译失败|编译出错|Build failed|未检测到已打开的HBuilderX|请先执行\s*cli\s*open/;
const MAX_OUTPUT = 2 * 1024 * 1024; // 部署输出收集上限（保留尾部）

// 通用子进程执行：收集输出（截尾）、超时 SIGTERM→SIGKILL、返回结构化结果。
// opts.signal：AbortSignal；中止时终止子进程，结果标记 aborted: true。
// opts.completionCheck：每 1 秒轮询的完成判据({output}) => null | {status:'complete',note} | {status:'failed',error}。
//   判据成立即终止子进程并返回结果——用于监听模式 CLI(编译完成后进程不退出)的场景。
// opts.timeoutMessage：自定义超时错误信息。
function runProcess({ command, args, cwd, env, timeoutMs, onOutput, signal, completionCheck, timeoutMessage }) {
  return new Promise((resolve) => {
    let resolved = false;
    let checkTimer = null;
    const stopChecks = () => {
      if (checkTimer) {
        clearInterval(checkTimer);
        checkTimer = null;
      }
    };
    const done = (result) => {
      if (resolved) return;
      resolved = true;
      stopChecks();
      resolve(result);
    };
    if (signal && signal.aborted) {
      done({ ok: false, exitCode: null, output: '', timedOut: false, aborted: true, error: '已取消', durationMs: 0 });
      return;
    }
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env: { ...process.env, ...(env || {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
        // 独立进程组:终止时可整组清理,避免派生进程持有输出管道导致 'close' 永不触发。
        detached: true,
      });
    } catch (e) {
      done({ ok: false, exitCode: null, output: '', timedOut: false, error: e.message, durationMs: 0 });
      return;
    }
    let output = '';
    let timedOut = false;
    let killed = false;
    let aborted = false;
    let graceTimer = null;
    const started = Date.now();
    const append = (chunk) => {
      try {
        output += chunk;
        if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
        if (onOutput) onOutput(chunk);
      } catch {
        // 输出回调异常不影响进程
      }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    // 整组终止:优先按进程组杀(含 CLI 自行派生的子进程),失败回退到直接杀子进程。
    const killTree = (sig) => {
      try {
        if (child.pid != null) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          // 进程已退出
        }
      }
    };
    const hardKill = () => {
      setTimeout(() => killTree('SIGKILL'), 3000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killed = true;
      killTree('SIGTERM');
      hardKill();
    }, timeoutMs);
    const onAbort = () => {
      aborted = true;
      killed = true;
      killTree('SIGTERM');
      hardKill();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      const message = err && err.code === 'ENOENT' ? `找不到可执行文件：${command}` : err ? err.message : String(err);
      done({ ok: false, exitCode: null, output, timedOut: false, error: message, durationMs: Date.now() - started });
    });
    const buildResult = (code, sig) => {
      if (aborted) {
        return {
          ok: false,
          exitCode: code,
          signal: sig,
          timedOut: false,
          aborted: true,
          output,
          error: '已取消',
          durationMs: Date.now() - started,
        };
      }
      return {
        ok: !killed && code === 0,
        exitCode: code,
        signal: sig,
        timedOut,
        output,
        error: timedOut ? (timeoutMessage || '部署超时') : code === 0 ? null : `进程退出码 ${code}`,
        durationMs: Date.now() - started,
      };
    };
    child.on('exit', (code, sig) => {
      // 子进程已退出但 'close' 迟迟不来(输出管道被其他进程持有)时,3 秒后强制收尾,避免永久卡死。
      graceTimer = setTimeout(() => {
        killTree('SIGKILL');
        done(buildResult(code, sig));
      }, 3000);
    });
    child.on('close', (code, sig) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      done(buildResult(code, sig));
    });
    // 完成判据轮询(如小程序「编译产物已写入」):成立即终止子进程并返回结果。
    if (typeof completionCheck === 'function') {
      checkTimer = setInterval(() => {
        if (resolved) {
          stopChecks();
          return;
        }
        let verdict;
        try {
          verdict = completionCheck({ output });
        } catch {
          verdict = null;
        }
        if (!verdict) return;
        killTree('SIGTERM');
        setTimeout(() => killTree('SIGKILL'), 2000);
        if (verdict.status === 'complete') {
          done({
            ok: true,
            exitCode: null,
            timedOut: false,
            output,
            note: verdict.note || null,
            durationMs: Date.now() - started,
          });
        } else {
          done({
            ok: false,
            exitCode: null,
            timedOut: false,
            output,
            error: verdict.error || '编译失败',
            durationMs: Date.now() - started,
          });
        }
      }, 1000);
    }
  });
}

// 从「Jenkins 构建」settings.json 读取任务列表。
export function listJenkinsJobs() {
  const configPath = JENKINS_CONFIG_PATHS.find((p) => existsSync(p));
  if (!configPath) {
    return { jobs: [], error: '未找到「Jenkins 构建」的 settings.json 配置文件' };
  }
  try {
    const data = JSON.parse(readFileSync(configPath, 'utf8'));
    const raw = Array.isArray(data.jobs) ? data.jobs : Array.isArray(data.projects) ? data.projects : [];
    const jobs = raw
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const jobName = JENKINS_JOB_FIELD_KEYS.map((k) => item[k]).find((v) => typeof v === 'string' && v.trim());
        if (!jobName) return null;
        return {
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : jobName.trim(),
          jobName: jobName.trim(),
          projectPath: typeof item.projectPath === 'string' ? item.projectPath : '',
          projectDir: typeof item.projectDir === 'string' ? item.projectDir : '',
        };
      })
      .filter(Boolean);
    return { jobs, configPath };
  } catch (e) {
    return { jobs: [], error: `解析 Jenkins 配置文件失败：${e.message}` };
  }
}

// 按项目路径匹配 Jenkins 任务（projectPath 相等，其次 projectDir 相等，再次项目目录名包含匹配）。
export function matchJenkinsJob(jobs, projectPath) {
  if (!Array.isArray(jobs) || jobs.length === 0) return null;
  const normalized = projectPath.replace(/\/+$/, '');
  const exact = jobs.find((j) => j.projectPath && j.projectPath.replace(/\/+$/, '') === normalized);
  if (exact) return exact;
  const byDir = jobs.find((j) => j.projectDir && j.projectDir.replace(/\/+$/, '') === normalized);
  if (byDir) return byDir;
  const dirName = basename(normalized);
  if (dirName) {
    const byName = jobs.find((j) => (j.projectPath || '').replace(/\/+$/, '').endsWith(sep + dirName)
      || (j.projectDir || '').replace(/\/+$/, '').endsWith(sep + dirName)
      || (j.projectPath || '').includes(dirName)
      || (j.projectDir || '').includes(dirName));
    if (byName) return byName;
  }
  return null;
}

// Jenkins GUI 可执行文件路径。
function jenkinsGuiPath() {
  return JENKINS_GUI_PATHS.find((p) => existsSync(p)) || JENKINS_GUI_PATHS[0];
}

// 「Jenkins 构建」settings.json 路径。
function resolveJenkinsConfigPath() {
  return JENKINS_CONFIG_PATHS.find((p) => existsSync(p)) || null;
}

// HBuilderX CLI 路径。
function hbuilderxCliPath() {
  return HBUILDERX_CLI_PATHS.find((p) => existsSync(p)) || HBUILDERX_CLI_PATHS[0];
}

// 微信开发者工具 CLI 路径。
function wechatCliPath() {
  return WECHAT_CLI_PATHS.find((p) => existsSync(p)) || WECHAT_CLI_PATHS[0];
}

// 正式环境上传版本号：北京时间 YYYYMMDD.HHmm（固定 UTC+8 换算，不受宿主时区影响）。
export function uploadVersionNow() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}${p2(now.getUTCMonth() + 1)}${p2(now.getUTCDate())}.${p2(now.getUTCHours())}${p2(now.getUTCMinutes())}`;
}

// 小程序项目 env 环境配置:编译前把环境文件复制为 env/env.js。
// 约定:项目 env/ 目录(或 src/env/)下文件名含 test/prod 关键字区分环境,env.js 为当前生效文件。
// 本插件部署测试环境 → 默认取文件名含 test 的文件;找不到则跳过(不阻塞编译)。
export function copyEnvFile({ workspace, keyword = 'test', onOutput }) {
  const log = (msg) => {
    try {
      if (onOutput) onOutput(msg + '\n');
    } catch {
      // 日志回调异常不影响部署
    }
  };
  const envDir = [join(workspace, 'env'), join(workspace, 'src', 'env')].find(
    (d) => existsSync(d) && statSync(d).isDirectory(),
  );
  if (!envDir) {
    log('未找到 env/ 目录,跳过环境配置复制\n');
    return { ok: true, skipped: true };
  }
  let names = [];
  try {
    names = readdirSync(envDir).filter((n) => n.toLowerCase().includes(keyword) && n !== 'env.js');
  } catch (e) {
    return { ok: false, error: `读取 ${envDir} 失败：${e.message}` };
  }
  if (names.length === 0) {
    log(`env/ 目录没有含「${keyword}」关键字的环境文件,跳过复制\n`);
    return { ok: true, skipped: true };
  }
  names.sort();
  const src = join(envDir, names[0]);
  const dest = join(envDir, 'env.js');
  try {
    copyFileSync(src, dest);
  } catch (e) {
    return { ok: false, error: `复制环境配置失败：${e.message}` };
  }
  log(`已复制环境配置：env/${names[0]} → env/env.js\n`);
  return { ok: true, copied: names[0] };
}

// Web 项目：调用桌面「Jenkins 构建」CLI 部署测试环境。
export function runJenkinsDeploy({ jobName, timeoutMs = DEPLOY_TIMEOUT_MS, onOutput, signal }) {
  const configPath = resolveJenkinsConfigPath();
  const binary = jenkinsGuiPath();
  if (!configPath) {
    return Promise.resolve({ ok: false, output: '', timedOut: false, error: '未找到 Jenkins 构建的 settings.json 配置文件', durationMs: 0 });
  }
  if (!existsSync(binary)) {
    return Promise.resolve({ ok: false, output: '', timedOut: false, error: `找不到 Jenkins 构建程序：${binary}`, durationMs: 0 });
  }
  return runProcess({
    command: binary,
    args: ['--cli', jobName],
    env: { JENKINS_GUI_CONFIG: configPath, NO_COLOR: '1' },
    timeoutMs,
    onOutput,
    signal,
  });
}

// 小程序编译产物目录:优先取已存在的候选目录,否则取 uni-app 约定的 dev 输出目录。
function mpDistDir(workspace) {
  for (const rel of MP_DIST_CANDIDATES) {
    const dir = join(workspace, rel);
    try {
      if (existsSync(dir) && statSync(dir).isDirectory()) return dir;
    } catch {
      // ignore
    }
  }
  return join(workspace, MP_DIST_CANDIDATES[0]);
}

// 小程序编译:复制 env 环境配置 → HBuilderX CLI launch → 等待编译产物 → 停止 CLI。
// keyword:环境关键字(test/prod),决定复制哪个环境文件到 env/env.js。
// `cli launch` 是监听模式:编译完成后进程不会自行退出,任务会一直显示「运行中」。
// 因此以编译产物写入为完成判据:产物在运行开始后写入且稳定 2.5 秒 → 编译完成,终止 CLI
// (HBuilderX 检测到客户端断开会自动结束编译会话);输出出现失败标记则提前判失败。
// 另:HBuilderX 未启动等启动失败(CLI 打印提示后以退出码 0 退出)由「失败标记」与「自然退出校验」双重判失败。
async function compileMiniProgram({ workspace, timeoutMs = MINIPROGRAM_TIMEOUT_MS, onOutput, signal, keyword }) {
  const cli = hbuilderxCliPath();
  if (!existsSync(cli)) {
    return { ok: false, output: '', timedOut: false, error: `找不到 HBuilderX CLI：${cli}`, durationMs: 0 };
  }
  // 编译前先复制 env 环境配置文件,复制失败则中止,避免用错环境编译。
  const envResult = copyEnvFile({ workspace, keyword, onOutput });
  if (!envResult.ok) {
    return { ok: false, output: '', timedOut: false, error: envResult.error, durationMs: 0 };
  }
  const log = (msg) => {
    try {
      if (onOutput) onOutput(msg + '\n');
    } catch {
      // 日志回调异常不影响部署
    }
  };
  const startedAt = Date.now();
  const distDir = mpDistDir(workspace);
  const artifacts = MP_ARTIFACT_FILES.map((f) => join(distDir, f));
  log(`等待 HBuilderX 编译完成(${keyword} 环境;launch 为监听模式,进程不会自行退出;以编译产物写入为完成判据)\n`);
  let lastMtime = 0;
  let stableSince = 0;
  const completionCheck = ({ output }) => {
    let maxMtime = 0;
    let found = 0;
    for (const f of artifacts) {
      try {
        const st = statSync(f);
        if (st.isFile()) {
          found++;
          if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
        }
      } catch {
        // 产物尚未生成
      }
    }
    if (found > 0 && maxMtime >= startedAt - 1000) {
      // 本次运行已写入新产物:写入时间稳定 2.5 秒判定编译完成
      if (maxMtime !== lastMtime) {
        lastMtime = maxMtime;
        stableSince = Date.now();
        return null;
      }
      if (Date.now() - stableSince >= 2500) {
        log('编译完成,正在停止 HBuilderX 监听进程…\n');
        return { status: 'complete', note: '编译产物已写入,已停止 HBuilderX 监听进程' };
      }
      return null;
    }
    // 尚无新产物:检查输出中的失败标记,提前失败而不必等超时(error 取命中行,便于面板直接定位)
    const out = output || '';
    if (HBUILDERX_FAIL_PATTERN.test(out)) {
      const line = out.split('\n').map((l) => l.trim()).find((l) => HBUILDERX_FAIL_PATTERN.test(l)) || '';
      return { status: 'failed', error: line ? line.slice(0, 200) : '编译失败(详见日志)' };
    }
    return null;
  };
  const res = await runProcess({
    command: cli,
    args: ['launch', 'mp-weixin', '--project', workspace],
    timeoutMs,
    timeoutMessage: `编译超时(${Math.round(timeoutMs / 60000)} 分钟内未检测到新的编译产物;若 HBuilderX 已在监听该项目,可能不会触发重新编译)`,
    onOutput,
    signal,
    completionCheck,
  });
  // 自然退出校验:监听模式下健康的编译会话 CLI 不会自行退出。若它以退出码 0 自然退出
  // 却没有新产物写入,基本是启动失败(如 HBuilderX 未打开时 CLI 打印提示后以 0 退出),改判失败,避免误报「部署成功」。
  let result = res;
  if (res.ok && !res.note) {
    const fresh = artifacts.some((f) => {
      try {
        const st = statSync(f);
        return st.isFile() && st.mtimeMs >= startedAt - 1000;
      } catch {
        return false;
      }
    });
    if (!fresh) {
      const lines = (res.output || '').split('\n').map((l) => l.trim()).filter(Boolean);
      const hint = lines.length ? `：${lines[lines.length - 1].slice(0, 200)}` : '(输出为空)';
      result = { ...res, ok: false, error: `HBuilderX CLI 提前退出且未检测到新的编译产物${hint}` };
    }
  }
  // env 复制结果随部署结果返回:core.js 写入运行备注(持久显示,不受日志行数上限影响)。
  return { ...result, env: envResult };
}

// 小程序项目(测试环境):用 HBuilderX CLI 编译并运行到微信小程序（由 HBuilderX 调起微信开发者工具）。
export function runMiniProgramDeploy({ workspace, timeoutMs = MINIPROGRAM_TIMEOUT_MS, onOutput, signal }) {
  return compileMiniProgram({ workspace, timeoutMs, onOutput, signal, keyword: 'test' });
}

// 小程序项目(正式环境):HBuilderX 编译后用微信开发者工具 CLI 上传代码包(发布体验版)。
// 上传版本号取北京时间 YYYYMMDD.HHmm;整体结果 ok 以上传为准,编译结果保留供日志与备注。
export async function runMiniProgramUpload({ workspace, timeoutMs = MINIPROGRAM_TIMEOUT_MS, uploadTimeoutMs = UPLOAD_TIMEOUT_MS, onOutput, signal, desc = '正式环境' }) {
  const compile = await compileMiniProgram({ workspace, timeoutMs, onOutput, signal, keyword: 'prod' });
  if (!compile.ok) return compile;
  // 编译成功 → 上传代码包。
  const cli = wechatCliPath();
  if (!existsSync(cli)) {
    return { ...compile, ok: false, error: `找不到微信开发者工具 CLI：${cli}` };
  }
  const log = (msg) => {
    try {
      if (onOutput) onOutput(msg + '\n');
    } catch {
      // 日志回调异常不影响部署
    }
  };
  const dist = mpDistDir(workspace);
  const version = uploadVersionNow();
  log(`> 微信开发者工具 CLI 上传代码包(版本 ${version},${desc})\n`);
  const up = await runProcess({
    command: cli,
    args: ['upload', '--project', dist, '-v', version, '-d', desc],
    timeoutMs: uploadTimeoutMs,
    timeoutMessage: `上传超时(${Math.round(uploadTimeoutMs / 60000)} 分钟内微信开发者工具未响应)`,
    onOutput,
    signal,
  });
  return {
    ...compile,
    ok: up.ok,
    timedOut: up.timedOut,
    aborted: up.aborted,
    durationMs: compile.durationMs + up.durationMs,
    error: up.ok ? null : up.error,
    exitCode: up.exitCode,
    upload: { version, desc, ok: up.ok },
  };
}

// 生成小程序预览二维码（发给他人扫码测试开发版）。
// 直接预览现有编译产物（不触发重新编译）：语义与微信开发者工具「预览」按钮一致，
// 需要微信开发者工具已安装并登录；扫码人需是该小程序项目的成员。
// CLI 把二维码写入临时文件（image 格式实测输出 JPEG、忽略扩展名），读为 base64
// 返回给面板后即刻删除临时文件。
export async function generatePreviewQrcode({ workspace, timeoutMs = PREVIEW_QR_TIMEOUT_MS, onOutput, signal }) {
  const cli = wechatCliPath();
  if (!existsSync(cli)) {
    return { ok: false, error: `找不到微信开发者工具 CLI：${cli}` };
  }
  const dist = mpDistDir(workspace);
  if (!existsSync(join(dist, 'app.json'))) {
    return { ok: false, error: `未找到小程序编译产物（${dist}），请先在 HBuilderX 运行到微信开发者工具（或点一次「部署测试环境」）后再试` };
  }
  const qrPath = join(tmpdir(), `dsh-preview-qr-${Date.now()}.png`);
  const res = await runProcess({
    command: cli,
    args: ['preview', '--project', dist, '--qr-format', 'image', '--qr-output', qrPath],
    timeoutMs,
    timeoutMessage: `生成预览二维码超时（${Math.round(timeoutMs / 60000)} 分钟内微信开发者工具未响应）`,
    onOutput,
    signal,
  });
  if (res.aborted) return { ok: false, aborted: true, error: '已取消' };
  // 实测 CLI 所有失败模式都以退出码 0 结束，成功与否以「二维码文件存在且非空」判定。
  let image = null;
  let mime = 'image/jpeg';
  try {
    const st = statSync(qrPath);
    if (st.isFile() && st.size > 0) {
      const buf = readFileSync(qrPath);
      image = buf.toString('base64');
      // 实测 CLI 的 image 格式输出 JPEG(470×470)；按魔数判定 MIME 以健壮。
      mime = buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        ? 'image/png'
        : 'image/jpeg';
    }
  } catch {
    // 二维码文件未生成
  } finally {
    try {
      unlinkSync(qrPath);
    } catch {
      // 临时文件清理失败不影响结果
    }
  }
  if (!image) {
    const errLine = String(res.output || '').split('\n')
      .map((l) => l.trim())
      .find((l) => /✖|\[error\]|Error|错误|失败|EPERM|not permitted|Cannot|cannot/i.test(l)) || '';
    return {
      ok: false,
      exitCode: res.exitCode,
      error: errLine
        ? `生成预览二维码失败：${errLine.slice(0, 300)}`
        : `生成预览二维码失败（退出码 ${res.exitCode ?? 'null'}，未产出二维码文件）`,
    };
  }
  return { ok: true, image, mime, dist, durationMs: res.durationMs };
}

// 自动检测项目类型：uni-app 小程序特征文件优先，否则 Web。
export function detectProjectType(projectPath) {
  const markers = ['pages.json', 'manifest.json', 'project.config.json'];
  for (const m of markers) {
    try {
      if (existsSync(join(projectPath, m))) return 'miniprogram';
    } catch {
      // ignore
    }
  }
  // uni-app 源码在 src/ 下时也常见，检查 src 目录。
  for (const m of markers) {
    try {
      if (existsSync(join(projectPath, 'src', m))) return 'miniprogram';
    } catch {
      // ignore
    }
  }
  return 'web';
}

// 部署入口：按项目类型分派到 Jenkins 或 HBuilderX。
export function deployProject({ project, workspace, timeoutMs, onOutput, signal }) {
  const type = project && project.type === 'miniprogram' ? 'miniprogram' : 'web';
  if (type === 'miniprogram') {
    const env = project && project.env === 'prod' ? 'prod' : 'test';
    // 正式环境:编译后上传代码包(发布体验版);测试环境:编译运行到微信开发者工具。
    if (env === 'prod') {
      return runMiniProgramUpload({ workspace, timeoutMs: timeoutMs || MINIPROGRAM_TIMEOUT_MS, onOutput, signal });
    }
    return runMiniProgramDeploy({ workspace, timeoutMs: timeoutMs || MINIPROGRAM_TIMEOUT_MS, onOutput, signal });
  }
  const jobName = project && project.jenkinsJob ? String(project.jenkinsJob).trim() : '';
  if (!jobName) {
    return Promise.resolve({ ok: false, output: '', timedOut: false, error: 'Web 项目还没有选择 Jenkins 构建任务', durationMs: 0 });
  }
  return runJenkinsDeploy({ jobName, timeoutMs: timeoutMs || DEPLOY_TIMEOUT_MS, onOutput, signal });
}
