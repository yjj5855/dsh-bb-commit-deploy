// 共享执行引擎：git 提交（+可选推送）与部署。工具与侧边栏面板共用。
// 通过 opts.onLog 输出逐行日志、opts.signal 支持取消。
import {
  isGitRepo,
  changedFiles,
  diffForMessage,
  commit as gitCommit,
  push as gitPush,
  createTag,
  defaultCommitMessage,
} from './git.js';
import {
  deployProject,
  detectProjectType,
  listJenkinsJobs,
  matchJenkinsJob,
} from './deploy.js';

// 把子进程原始输出块组装成整行回调（git 分 stdout/stderr；部署只有合并流）。
function createLineLogger(onLog) {
  const buffers = { stdout: '', stderr: '' };
  const emit = (stream) => {
    const parts = buffers[stream].split('\n');
    buffers[stream] = parts.pop();
    for (const line of parts) {
      const text = line.replace(/\r$/, '');
      if (text.trim()) onLog(text);
    }
  };
  return {
    onGitOutput(stream, chunk) {
      buffers[stream] += chunk;
      emit(stream);
    },
    onDeployOutput(chunk) {
      buffers.stdout += chunk;
      emit('stdout');
    },
    flush() {
      for (const s of ['stdout', 'stderr']) {
        const text = buffers[s].replace(/\r$/, '');
        if (text.trim()) onLog(text);
        buffers[s] = '';
      }
    },
  };
}

// 正式环境 tag 版本号：YYMMDD.HHmm（北京时间，release-tag 约定；
// 与上传代码包版本 YYYYMMDD.HHM 不同，两者并存）。固定 +8 时区偏移取 UTC 分量。
export function tagVersionNow(now = Date.now()) {
  const d = new Date(now + 8 * 3600 * 1000);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(d.getUTCFullYear() % 100)}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}.${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}`;
}

// 主流程。返回 { ok, summary, commit, deploy, notes, aborted }。
export async function runCommitDeploy(opts = {}) {
  const {
    projectPath,
    commitMessage,
    messageGenerator,
    push: shouldPush = false,
    deploy: shouldDeploy = true,
    projectType,
    jenkinsJob,
    env = 'test',
    onLog = () => {},
    signal,
  } = opts;
  const logger = createLineLogger(onLog);
  const notes = [];
  const gitOpts = { onOutput: logger.onGitOutput, signal };
  // 收集部署原始输出尾部，供工具结果展示（面板走日志流，不依赖它）。
  let deployOutput = '';
  const collectDeployOutput = (chunk) => {
    deployOutput += chunk;
    if (deployOutput.length > 200000) deployOutput = deployOutput.slice(-200000);
    logger.onDeployOutput(chunk);
  };
  const tailOf = (text, max) => (text && text.length > max ? text.slice(-max) : text || '');

  const aborted = () => !!(signal && signal.aborted);
  const cancelledResult = (partial) => ({
    ok: false,
    aborted: true,
    summary: '已取消',
    ...partial,
  });

  if (!projectPath || typeof projectPath !== 'string') {
    return { ok: false, summary: '缺少项目路径', commit: null, deploy: null };
  }
  if (aborted()) return cancelledResult({ commit: null, deploy: null });

  onLog(`项目：${projectPath}`);
  if (!(await isGitRepo(projectPath, gitOpts))) {
    logger.flush();
    return { ok: false, summary: `「${projectPath}」不是一个 git 仓库`, commit: null, deploy: null };
  }

  // 1) 提交
  let message = typeof commitMessage === 'string' ? commitMessage.trim() : '';
  if (!message) {
    const files = await changedFiles(projectPath, gitOpts);
    let generated = '';
    if (typeof messageGenerator === 'function' && files.length > 0) {
      // 方案 1：LLM 按改动内容生成语义化提交信息；失败/不可用时降级为兜底信息。
      onLog('> 生成提交信息（LLM）');
      // diff 仅作 LLM 输入，不写入日志流：内容可能数千行，会淹没其余日志。
      const diff = await diffForMessage(projectPath, { signal });
      logger.flush();
      if (aborted()) return cancelledResult({ commit: null, deploy: null });
      generated = (await messageGenerator({ files, diff, signal, onLog })) || '';
    }
    if (generated.trim()) {
      message = generated.trim();
      notes.push('提交信息由 LLM 根据改动生成');
      onLog(`提交信息（LLM 生成）：${message.split('\n')[0]}`);
    } else {
      message = defaultCommitMessage(files);
      notes.push('未提供提交信息，已按改动文件生成兜底信息');
      onLog(`提交信息（自动生成）：${message.split('\n')[0]}`);
    }
  } else {
    onLog(`提交信息：${message.split('\n')[0]}`);
  }

  if (aborted()) return cancelledResult({ commit: null, deploy: null });
  onLog('> git add -A && git commit');
  const commitRes = await gitCommit(projectPath, message, gitOpts);
  logger.flush();
  const commit = { committed: commitRes.committed };
  if (commitRes.branch) commit.branch = commitRes.branch;
  if (commitRes.reason) commit.reason = commitRes.reason;
  if (commitRes.error) commit.error = commitRes.error;
  if (commitRes.aborted) return cancelledResult({ commit, deploy: null });
  if (commitRes.committed) {
    onLog(`提交成功${commit.branch ? `（分支 ${commit.branch}）` : ''}`);
  } else {
    onLog(`未提交：${commitRes.reason || commitRes.error || '未知原因'}`);
  }

  const commitHardFailed = !commitRes.committed && !!commitRes.error;

  // 提前判定项目类型：Web 部署依赖「先推送、远程服务器拉取最新代码再构建」，需在推送前知道类型。
  const resolvedType = (projectType === 'miniprogram' || projectType === 'web')
    ? projectType
    : (shouldDeploy ? detectProjectType(projectPath) : null);
  // Web 项目部署前必须先推送到远程；未勾选推送时自动开启并说明。
  const webDeploy = shouldDeploy && !commitHardFailed && resolvedType === 'web';
  if (webDeploy && !shouldPush) {
    notes.push('Web 项目部署需要先推送到远程，已自动开启推送');
    onLog('Web 项目部署需要先推送到远程，已自动开启推送');
  }
  // 正式环境部署（小程序）需要推送 tag，强制开启推送（顺序：提交 → 推送 → 编译 → 上传 → 上传成功后打 tag）。
  const prodMp = shouldDeploy && !commitHardFailed && env === 'prod' && resolvedType === 'miniprogram';
  if (prodMp && !shouldPush) {
    notes.push('正式环境部署需要推送 tag，已自动开启推送');
    onLog('正式环境部署需要推送 tag，已自动开启推送');
  }

  // 2) 推送：
  // - 勾选了推送且本次有新提交 → 推送；
  // - Web 部署前置：无论是否有新提交都推送一次，确保远程服务器能拿到最新代码。
  // - 正式环境部署前置：上传成功后需要把 tag 推送到远程，先确保分支已推送。
  const pushNeeded = !commitHardFailed && (webDeploy || prodMp || (shouldPush && commitRes.committed));
  let pushOk = null; // null=未推送；true/false=推送结果
  if (pushNeeded) {
    if (aborted()) return cancelledResult({ commit, deploy: null });
    onLog('> git push');
    const pushRes = await gitPush(projectPath, gitOpts);
    logger.flush();
    commit.pushed = pushRes.ok;
    pushOk = pushRes.ok;
    if (pushRes.aborted) return cancelledResult({ commit, deploy: null });
    if (pushRes.ok) {
      onLog('推送成功');
    } else {
      notes.push(`推送失败：${pushRes.error}`);
      onLog(`推送失败：${pushRes.error}`);
    }
  }

  let overallOk = !commitHardFailed;
  let deploy = null;

  // 3) 可选部署
  if (shouldDeploy && !commitHardFailed) {
    if (aborted()) return cancelledResult({ commit, deploy: null });
    const type = resolvedType;
    deploy = { type, ok: false, skipped: false };

    // 正式环境部署仅小程序支持；Web 项目只有测试环境。
    if (env === 'prod' && type !== 'miniprogram') {
      deploy.skipped = true;
      deploy.reason = '正式环境部署仅支持小程序项目，Web 项目只有测试环境';
      onLog(`部署跳过：${deploy.reason}`);
    // Web 部署前置校验：推送必须成功，否则远程服务器拉不到最新代码，构建的会是旧代码。
    } else if (type === 'web' && pushOk === false) {
      deploy.skipped = true;
      deploy.reason = '推送失败，远程服务器无法获取最新代码，已跳过部署';
      onLog(`部署跳过：${deploy.reason}`);
    } else if (type === 'miniprogram') {
      const isProd = env === 'prod';
      deploy.target = 'mp-weixin';
      deploy.env = env;
      // 正式环境：tag 在上传成功后再打，避免上传失败在 git 记录里留下假 tag。
      // 推送失败时提前中止：上传成功后需要把 tag 推送到远程，远程必须可用。
      const prodAborted = isProd && pushOk === false;
      if (prodAborted) {
        deploy.ok = false;
        deploy.reason = '推送失败，正式环境部署已中止';
        onLog(`部署中止：${deploy.reason}`);
        onLog('未执行上传，未打 tag');
      }
      if (!prodAborted) {
        onLog(isProd
          ? '> HBuilderX CLI 编译（正式环境）→ 微信开发者工具 CLI 上传代码包'
          : '> HBuilderX CLI launch mp-weixin（微信开发者工具将打开运行）');
        deployOutput = '';
        const res = await deployProject({ project: { type: 'miniprogram', env }, workspace: projectPath, onOutput: collectDeployOutput, signal });
        // env 复制结果写入运行备注:备注进 summary,不受日志行数上限影响,不会被大量编译输出淹没。
        if (res.env && res.env.copied) notes.push(`已复制环境配置：env/${res.env.copied} → env/env.js${isProd ? '（正式环境）' : ''}`);
        logger.flush();
        Object.assign(deploy, {
          ok: res.ok,
          timedOut: res.timedOut,
          aborted: res.aborted || undefined,
          durationMs: res.durationMs,
          error: res.error || undefined,
          exitCode: typeof res.exitCode === 'number' ? res.exitCode : undefined,
          output: tailOf(deployOutput, 4000) || undefined,
        });
        if (res.aborted) return cancelledResult({ commit, deploy });
        if (isProd && res.upload) {
          deploy.uploadVersion = res.upload.version;
          if (res.ok) {
            notes.push(`已上传正式环境代码包，版本 ${res.upload.version}`);
            onLog(`上传成功（版本 ${res.upload.version}）`);
          }
        }
        onLog(`小程序${isProd ? '上传' : '运行'}${deploy.ok ? '成功' : '失败'}${deploy.durationMs != null ? `（耗时 ${Math.round(deploy.durationMs / 1000)} 秒）` : ''}`);
        // 正式环境：上传成功后才打 tag（YYMMDD.HHmm）并推送到远程；上传失败不打 tag。
        // 打 tag 失败不影响已完成的上传，仅记入备注与 tagError（tag 可事后手动补打）。
        if (isProd && deploy.ok) {
          const tag = tagVersionNow();
          onLog(`> 上传成功，打版本 tag ${tag} 并推送到远程`);
          const tagRes = await createTag(projectPath, tag, { ...gitOpts, pushTag: true });
          logger.flush();
          if (tagRes.aborted) return cancelledResult({ commit, deploy });
          if (tagRes.ok) {
            deploy.tag = tag;
            notes.push(`已打 tag ${tag} 并推送到远程`);
            onLog(`已打 tag ${tag} 并推送到远程`);
          } else {
            deploy.tagError = tagRes.error;
            notes.push(`上传成功但打 tag 失败：${tagRes.error}（未打 tag，可稍后手动补打）`);
            onLog(`打 tag 失败（上传已完成，不影响发布）：${tagRes.error}`);
          }
        }
      }
    } else {
      let job = typeof jenkinsJob === 'string' ? jenkinsJob.trim() : '';
      if (!job) {
        const { jobs } = listJenkinsJobs();
        const matched = matchJenkinsJob(jobs, projectPath);
        if (matched) {
          job = matched.jobName || matched.name;
          notes.push(`已自动匹配 Jenkins 任务：${matched.name}（${matched.jobName}）`);
          onLog(`自动匹配 Jenkins 任务：${matched.name}（${matched.jobName}）`);
        }
      }
      if (!job) {
        const { jobs, error } = listJenkinsJobs();
        deploy.skipped = true;
        deploy.reason = error || '未能确定 Jenkins 构建任务，请先在项目配置中选择';
        onLog(`部署跳过：${deploy.reason}`);
        if (Array.isArray(jobs) && jobs.length) {
          deploy.availableJobs = jobs.map((j) => `${j.name}（${j.jobName}）`);
        }
      } else {
        deploy.target = job;
        onLog(`> Jenkins 构建 ${job}`);
        deployOutput = '';
        const res = await deployProject({ project: { type: 'web', jenkinsJob: job }, workspace: projectPath, onOutput: collectDeployOutput, signal });
        logger.flush();
        Object.assign(deploy, {
          ok: res.ok,
          timedOut: res.timedOut,
          aborted: res.aborted || undefined,
          durationMs: res.durationMs,
          error: res.error || undefined,
          exitCode: typeof res.exitCode === 'number' ? res.exitCode : undefined,
          output: tailOf(deployOutput, 4000) || undefined,
        });
        if (res.aborted) return cancelledResult({ commit, deploy });
        onLog(`Jenkins 部署${deploy.ok ? '成功' : '失败'}${deploy.durationMs != null ? `（耗时 ${Math.round(deploy.durationMs / 1000)} 秒）` : ''}`);
      }
    }
    overallOk = overallOk && deploy.ok === true;
  }

  // 4) 汇总
  let summary;
  if (commitHardFailed) {
    summary = `提交失败：${commit.error}`;
  } else {
    const parts = [];
    parts.push(commitRes.committed ? `已提交${commit.branch ? '到 ' + commit.branch : ''}` : (commit.reason || '未提交'));
    if (commit.pushed === true) parts.push('已推送');
    if (shouldDeploy && deploy) {
      if (deploy.skipped) parts.push(`部署已跳过（${deploy.reason}）`);
      else if (deploy.type === 'miniprogram' && deploy.env === 'prod') {
        if (deploy.ok) parts.push(`已上传正式环境代码包${deploy.uploadVersion ? `（版本 ${deploy.uploadVersion}）` : ''}`);
        if (deploy.tag) parts.push(`已打 tag ${deploy.tag}`);
        if (!deploy.ok) parts.push(deploy.reason || '正式环境部署失败（上传未成功，未打 tag）');
        else if (deploy.tagError) parts.push(`打 tag 失败：${deploy.tagError}`);
      }
      else parts.push(`部署${deploy.ok ? '成功' : '失败'}`);
    }
    summary = parts.join('；');
  }

  onLog(`结果：${summary}`);
  const result = { ok: overallOk, summary, commit, deploy };
  if (notes.length) result.notes = notes;
  return result;
}
