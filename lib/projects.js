// 项目配置存储：~/.dsh/commit-deploy-projects.json（与 $DSH_HOME 一致）。
// 纯数据文件，不做插件 Config（避免改配置触发插件重启）。
// v2 按工作区分桶保存：{ version: 2, workspaces: { "<工作区目录>": [项目] }, legacy?: [...] }；
// v1 旧格式 { version: 1, projects: [...] } 读作 legacy 全局配置，可在面板导入到某个工作区。
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

const FILE_NAME = 'commit-deploy-projects.json';

function dataFile() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() ? process.env.DSH_HOME.trim() : join(homedir(), '.dsh');
  return join(home, FILE_NAME);
}

// 工作区键归一化：去首尾空白与结尾斜杠（根路径 "/" 保留）。空串表示未识别。
export function normalizeWorkspace(dir) {
  if (typeof dir !== 'string') return '';
  let d = dir.trim();
  if (d && d.length > 1) d = d.replace(/[\\/]+$/, '');
  return d;
}

// 读取整个存储；文件缺失/损坏时返回空结构（损坏文件备份为 .bak）。
export function loadStore() {
  const file = dataFile();
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, workspaces: {}, legacy: [], file };
    return { ok: false, workspaces: {}, legacy: [], file, error: `读取项目配置失败：${e.message}` };
  }
  try {
    const data = JSON.parse(raw);
    // v1 旧格式：无 workspaces 字段且 projects 为数组 → 全部视为 legacy 全局配置。
    if (data && !data.workspaces && Array.isArray(data.projects)) {
      return { ok: true, workspaces: {}, legacy: data.projects.map(normalizeProject).filter(Boolean), file };
    }
    const workspaces = {};
    if (data && data.workspaces && typeof data.workspaces === 'object') {
      for (const [key, list] of Object.entries(data.workspaces)) {
        if (Array.isArray(list)) workspaces[normalizeWorkspace(key)] = list.map(normalizeProject).filter(Boolean);
      }
    }
    const legacy = Array.isArray(data && data.legacy) ? data.legacy.map(normalizeProject).filter(Boolean) : [];
    return { ok: true, workspaces, legacy, file };
  } catch {
    try {
      writeFileSync(`${file}.bak`, raw, 'utf8');
    } catch {
      // 备份失败不影响主流程
    }
    return { ok: true, workspaces: {}, legacy: [], file, error: '项目配置文件已损坏，已备份为 .bak 并重置' };
  }
}

// 原子保存整个存储（临时文件 + rename）。legacy 为空时不写盘。
export function saveStore(store) {
  const file = dataFile();
  mkdirSync(dirname(file), { recursive: true });
  const out = { version: 2, workspaces: (store && store.workspaces) || {} };
  if (store && Array.isArray(store.legacy) && store.legacy.length) out.legacy = store.legacy;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
  renameSync(tmp, file);
  return file;
}

// 取某工作区的项目列表（工作区未识别或无配置时为空数组）。
export function getWorkspaceProjects(store, workspace) {
  const key = normalizeWorkspace(workspace);
  if (!key) return [];
  const list = store && store.workspaces ? store.workspaces[key] : null;
  return Array.isArray(list) ? list : [];
}

export function newProjectId() {
  return randomUUID();
}

// 归一化单个项目配置；非法返回 null。
// v3:项目信息与部署信息解耦——项目信息(id/name/path/type)设置一次,
// 部署信息按环境分别设置(deployments.test / deployments.prod)。
// v2 旧扁平字段(env/push/deploy/jenkinsJob)读取时自动迁移:
//   env=prod 的项目仅启用正式环境;否则启用测试环境(跟随 deploy 开关)。
export function normalizeProject(p) {
  if (!p || typeof p !== 'object') return null;
  const path = typeof p.path === 'string' ? p.path.trim() : '';
  if (!path) return null;
  const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : dirname(path.replace(/\/+$/, ''));
  const type = p.type === 'web' || p.type === 'miniprogram' ? p.type : 'auto';
  const dep = p.deployments && typeof p.deployments === 'object' ? p.deployments : null;
  const legacy = !dep;
  const tSrc = dep && dep.test && typeof dep.test === 'object' ? dep.test : {};
  const pSrc = dep && dep.prod && typeof dep.prod === 'object' ? dep.prod : {};
  const job = (s) => (typeof s === 'string' && s.trim() ? s.trim() : null);
  // 测试环境:小程序编译运行到微信开发者工具;web 走 Jenkins 构建。
  const test = {
    enabled: legacy ? (p.env === 'prod' ? false : p.deploy !== false) : tSrc.enabled !== false,
    push: legacy ? p.push === true : tSrc.push === true,
    jenkinsJob: legacy ? job(p.jenkinsJob) : job(tSrc.jenkinsJob),
  };
  // 正式环境:小程序编译到微信开发者工具 → 上传代码包 → 上传成功后打 tag 并推送。
  const prod = {
    enabled: legacy ? p.env === 'prod' && p.deploy !== false : pSrc.enabled === true,
  };
  return {
    id: typeof p.id === 'string' && p.id ? p.id : newProjectId(),
    name,
    path,
    type,
    deployments: { test, prod },
  };
}

// 按 id 查找。
export function findProject(projects, id) {
  return projects.find((p) => p.id === id) || null;
}

// 新增或更新（按 id；id 为空则新增）。返回 { projects, project, error }。
export function upsertProject(projects, input) {
  const incoming = normalizeProject(input);
  if (!incoming) return { projects, project: null, error: '项目路径不能为空' };
  const idx = projects.findIndex((p) => p.id === incoming.id);
  // 同路径只保留一个项目。
  const dupIdx = projects.findIndex((p) => p.path === incoming.path && p.id !== incoming.id);
  if (dupIdx >= 0) projects.splice(dupIdx, 1);
  let project;
  if (idx >= 0) {
    projects[idx] = incoming;
    project = incoming;
  } else {
    projects.push(incoming);
    project = incoming;
  }
  return { projects, project, error: null };
}

// 删除项目。返回 { projects, removed, error }。
export function removeProject(projects, id) {
  const idx = projects.findIndex((p) => p.id === id);
  if (idx < 0) return { projects, removed: false, error: '项目不存在' };
  projects.splice(idx, 1);
  return { projects, removed: true, error: null };
}
