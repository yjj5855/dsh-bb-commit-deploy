// 客户端侧：右侧边栏「提交部署」标签页 —— 项目配置（按环境）+ 一键部署 + 实时日志。
// 纯 JS（无构建），React 来自浏览器模块表；HTTP 走 /api/commit-deploy/*（宿主精确 Fetch 路由）。
// 以 page 类型 tab 注册进右侧边栏（两阶段：类型入 sidebarRightTabs，body 入 sidebar.right.pane.tab）。
window.__ModuleLoader__.load({
  id: 'dsh-bb-commit-deploy',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;

    const TAB_ID = 'dsh-bb-commit-deploy';
    const TAB_KIND = 'commit-deploy';
    const API = '/api/commit-deploy';
    const STYLE_ID = 'cdp-plugin-styles';

    // ---------- 样式（一次性注入，cdp- 前缀避免冲突） ----------
    function ensureStyles() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
      const css = `
.cdp-root { display: flex; flex-direction: column; height: 100%; min-height: 0; box-sizing: border-box; padding: 12px 14px; gap: 10px; font-size: 13px; color: var(--dsw-alias-label-primary, #0f1115); font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif); }
.cdp-header { display: flex; align-items: center; gap: 10px; }
.cdp-title { font-size: 15px; font-weight: 600; letter-spacing: 0.1px; }
.cdp-subtitle { margin-top: 2px; color: var(--dsw-alias-label-tertiary, #81858c); font-size: 11px; line-height: 1.5; }
.cdp-spacer { flex: 1; }
/* 错误横幅:danger 色调 8% 底 + 30% 发丝描边(Tag danger 调的横幅扩展) */
.cdp-banner { display: flex; align-items: flex-start; gap: 8px; padding: 8px 12px; border-radius: var(--dsw-radius-md, 12px); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 8%, transparent); box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 30%, transparent); color: var(--dsw-alias-state-error-primary, #ec1313); font-size: 12px; line-height: 1.5; }
.cdp-banner button { border: none; background: none; color: inherit; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
/* 分段 tab(DSH SegmentedTabs:platform 色轨道 + layer-3 滑块 + 发丝描边) */
.cdp-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 2px; padding: 3px; border-radius: var(--dsw-radius-lg, 16px); background: var(--dsw-alias-bg-module-platform, #f5f6f7); }
.cdp-tab { appearance: none; border: none; height: 30px; border-radius: var(--dsw-radius-md, 12px); background: transparent; font-size: 13px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary, #61666b); cursor: pointer; transition: color 180ms ease, background-color 180ms ease; }
@media (hover: hover) { .cdp-tab:hover:not(.active) { color: var(--dsw-alias-label-primary, #0f1115); } }
.cdp-tab.active { background: var(--dsw-alias-bg-layer-3, #ffffff); color: var(--dsw-alias-label-primary, #0f1115); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12)); }
.cdp-tab:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4176e6)); outline-offset: -2px; }
/* 列表与卡片(settings 卡片令牌:layer-2 底 + l4 发丝描边) */
.cdp-list { display: flex; flex-direction: column; gap: 8px; overflow-y: auto; min-height: 0; }
.cdp-card { border-radius: var(--dsw-radius-md, 12px); padding: 12px 14px; background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(0, 0, 0, 0.16))); }
.cdp-card-top { display: flex; align-items: center; gap: 8px; }
.cdp-card-name { font-weight: 600; font-size: 13px; }
.cdp-card-path { margin-top: 3px; color: var(--dsw-alias-label-tertiary, #81858c); font-size: 11px; line-height: 1.5; word-break: break-all; }
.cdp-chips { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 8px; }
/* 标签(DSH Tag:胶囊 999px + corner-shape round,状态调 = 状态色 10% 底 + 状态色字) */
.cdp-chip { display: inline-flex; align-items: center; border-radius: 999px; corner-shape: round; padding: 1px 8px; font-size: 11px; line-height: 17px; font-weight: 500; white-space: nowrap; background: var(--dsw-alias-bg-module-platform, #f5f6f7); color: var(--dsw-alias-label-secondary, #61666b); }
.cdp-chip.on, .cdp-chip.running { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4176e6) 10%, transparent); color: var(--dsw-alias-state-business-primary, #4176e6); }
.cdp-chip.success { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 10%, transparent); color: var(--dsw-alias-state-success-primary, #22c55e); }
.cdp-chip.failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 10%, transparent); color: var(--dsw-alias-state-error-primary, #ec1313); }
.cdp-chip.cancelled, .cdp-chip.warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 12%, transparent); color: var(--dsw-alias-state-warn-label, #dd8629); }
.cdp-card-actions { display: flex; gap: 6px; margin-top: 10px; flex-wrap: wrap; }
/* 按钮(DSH Button:ghost 默认 + primary 实心 + warn 琥珀警示(正式环境/发布) + danger 红字危险底,disabled 0.4) */
.cdp-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 12px; border: none; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-primary, #0f1115); font-size: 12px; line-height: 18px; cursor: pointer; transition: background-color 120ms ease, color 120ms ease; }
@media (hover: hover) {
  .cdp-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06)); }
  .cdp-btn.primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, #43454a); }
  .cdp-btn.danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, rgba(236, 19, 19, 0.05)); }
  .cdp-btn.warn:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 24%, transparent); }
}
.cdp-btn:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.1)); }
.cdp-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.cdp-btn:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4176e6)); outline-offset: 1px; }
.cdp-btn.primary { background: var(--dsw-alias-button-primary-fill, #0f1115); color: var(--dsw-alias-label-primary-foreground, #ffffff); }
.cdp-btn.danger { color: var(--dsw-alias-state-error-primary, #ec1313); }
/* 正式环境警示按钮:琥珀底+发丝描边,与测试环境的深色主按钮明显区分,防止误点 */
.cdp-btn.warn { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 14%, transparent); color: var(--dsw-alias-state-warn-label, #dd8629); box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 40%, transparent); }
/* 表单(ConfigField:发丝描边容器 + 12px 二级标签 + 32px 输入框聚焦品牌色) */
    .cdp-form { display: flex; flex-direction: column; gap: 14px; padding: 14px; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-layer-2, #ffffff); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); }
.cdp-form-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.cdp-field { display: flex; flex-direction: column; gap: 5px; flex: 1; min-width: 180px; }
.cdp-field label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary, #61666b); }
.cdp-input, .cdp-select { height: 32px; padding: 0 10px; border: 0.5px solid var(--dsw-alias-border-l4, rgba(0, 0, 0, 0.16)); border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-layer-1, #ffffff); color: var(--dsw-alias-label-primary, #0f1115); font-size: 13px; font-family: inherit; outline: none; transition: border-color 120ms ease; }
.cdp-input:focus, .cdp-select:focus { border-color: var(--dsw-alias-state-business-primary, #4176e6); }
.cdp-input::placeholder { color: var(--dsw-alias-label-tertiary, #81858c); }
.cdp-check { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--dsw-alias-label-secondary, #61666b); cursor: pointer; }
    /* 表单分区(项目信息/部署信息)与环境子块:发丝描边分组 */
    .cdp-section { display: flex; flex-direction: column; gap: 10px; }
    .cdp-section-title { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary, #61666b); }
    /* 环境卡片:头部(名称+开关) → 发丝分隔线 → 配置体,间距分层 */
    .cdp-deploy-block { display: flex; flex-direction: column; padding: 12px 14px; border-radius: var(--dsw-radius-md, 12px); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); }
    .cdp-deploy-head { display: flex; align-items: center; gap: 10px; }
    .cdp-deploy-name { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, #0f1115); }
    .cdp-deploy-body { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); }
    /* 执行流程提示:浅底信息块 */
    .cdp-flow-hint { display: flex; flex-direction: column; gap: 4px; padding: 9px 11px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-module-platform, #f5f6f7); color: var(--dsw-alias-label-tertiary, #81858c); font-size: 11px; line-height: 1.6; }
    .cdp-flow-title { font-weight: 600; color: var(--dsw-alias-label-secondary, #61666b); }
/* 开关(DSH Switch:36×20 胶囊轨道,checked = brand 色,16px 圆钮平移 120ms) */
.cdp-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12)); cursor: pointer; transition: background-color 120ms ease; }
.cdp-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary, #0f1115); }
.cdp-switch:disabled { cursor: default; opacity: 0.5; }
.cdp-switch:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #4176e6)); outline-offset: 2px; }
.cdp-switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-label-primary-foreground, #ffffff); transition: transform 120ms ease; }
.cdp-switch[aria-checked='false'] .cdp-switch-thumb { background: var(--dsw-alias-switch-thumb, #adb2b8); }
.cdp-switch[aria-checked='true'] .cdp-switch-thumb { transform: translateX(16px); }
.cdp-empty { color: var(--dsw-alias-label-tertiary, #81858c); text-align: center; padding: 36px 0; font-size: 12px; }
.cdp-log-header { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
/* 运行状态徽标:与 chip 同几何,状态色调 */
.cdp-status { display: inline-flex; align-items: center; border-radius: 999px; corner-shape: round; padding: 1px 8px; font-size: 11px; line-height: 17px; font-weight: 500; background: var(--dsw-alias-bg-module-platform, #f5f6f7); color: var(--dsw-alias-label-secondary, #61666b); }
.cdp-status.running { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #4176e6) 10%, transparent); color: var(--dsw-alias-state-business-primary, #4176e6); }
.cdp-status.success { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #22c55e) 10%, transparent); color: var(--dsw-alias-state-success-primary, #22c55e); }
.cdp-status.failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 10%, transparent); color: var(--dsw-alias-state-error-primary, #ec1313); }
.cdp-status.cancelled { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 12%, transparent); color: var(--dsw-alias-state-warn-label, #dd8629); }
/* 日志区:代码块底色 + 代码字体令牌 */
.cdp-log { flex: 1; min-height: 0; overflow-y: auto; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-markdown-code-block, #f9fafb); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); padding: 10px 12px; font-family: var(--ds-font-family-code, 'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas, Menlo, monospace); font-size: 12px; line-height: 1.7; white-space: pre-wrap; word-break: break-all; }
.cdp-log-line { min-height: 1.7em; }
.cdp-log-time { color: var(--dsw-alias-label-caption, #adb2b8); user-select: none; }
.cdp-hint { color: var(--dsw-alias-label-tertiary, #81858c); font-size: 11px; line-height: 1.5; }
/* 旧版导入横幅:warn 色调 */
.cdp-legacy { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: var(--dsw-radius-md, 12px); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 10%, transparent); box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 30%, transparent); color: var(--dsw-alias-state-warn-label, #dd8629); font-size: 12px; }
.cdp-toolbar { display: flex; align-items: center; gap: 8px; }
.cdp-run-row { display: flex; align-items: center; gap: 8px; padding: 9px 12px; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff)); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(0, 0, 0, 0.16))); cursor: pointer; transition: background-color 120ms ease; }
@media (hover: hover) { .cdp-run-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06)); } }
.cdp-run-name { font-weight: 600; font-size: 12px; }
/* 预览二维码弹窗：原生 dialog 元素（showModal 顶层渲染，不受侧栏容器 overflow/transform 影响）；
   头部（标题+项目名胶囊）→ 发丝分隔线 → 主体 → 发丝分隔线 → 操作栏，与 deploy-block 层次一致 */
.cdp-qr-dialog { width: min(360px, calc(100vw - 48px)); max-height: calc(100vh - 48px); overflow: auto; border: none; padding: 0; background: var(--dsw-alias-bg-layer-2, #ffffff); color: var(--dsw-alias-label-primary, #0f1115); border-radius: var(--dsw-radius-lg, 16px); box-shadow: 0 20px 56px rgba(0, 0, 0, 0.22), inset 0 0 0 0.5px var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); }
.cdp-qr-dialog[open] { display: flex; flex-direction: column; animation: cdp-qr-in 180ms ease; }
.cdp-qr-dialog:not([open]) { display: none; }
.cdp-qr-dialog::backdrop { background: rgba(0, 0, 0, 0.4); }
@keyframes cdp-qr-in { from { opacity: 0; transform: translateY(6px) scale(0.98); } }
.cdp-qr-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 16px; border-bottom: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); }
.cdp-qr-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, #0f1115); }
.cdp-qr-proj { max-width: 150px; overflow: hidden; text-overflow: ellipsis; }
.cdp-qr-body { display: flex; flex-direction: column; gap: 12px; padding: 16px; }
.cdp-qr-sub { font-size: 11px; color: var(--dsw-alias-label-tertiary, #81858c); line-height: 1.6; }
.cdp-qr-imgwrap { position: relative; align-self: center; width: 240px; height: 240px; overflow: hidden; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-module-platform, #f5f6f7); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); display: flex; align-items: center; justify-content: center; }
.cdp-qr-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #ffffff; display: block; }
.cdp-qr-loading { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 10px; align-items: center; justify-content: center; font-size: 12px; color: var(--dsw-alias-label-secondary, #61666b); text-align: center; padding: 0 20px; line-height: 1.6; }
.cdp-qr-fail { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 8px; align-items: center; justify-content: center; color: var(--dsw-alias-label-tertiary, #81858c); font-size: 12px; }
.cdp-qr-spin { width: 20px; height: 20px; border-radius: 50%; border: 2px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12)); border-top-color: var(--dsw-alias-state-business-primary, #4176e6); animation: cdp-qr-spin 0.9s linear infinite; }
@keyframes cdp-qr-spin { to { transform: rotate(360deg); } }
/* 错误块:与横幅同调(error 8% 底 + 30% 发丝描边) */
.cdp-qr-error { font-size: 11px; line-height: 1.5; color: var(--dsw-alias-state-error-primary, #ec1313); background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 8%, transparent); box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--dsw-alias-state-error-primary, #ec1313) 30%, transparent); border-radius: var(--dsw-radius-sm, 8px); padding: 8px 10px; word-break: break-all; max-height: 96px; overflow: auto; }
.cdp-qr-actions { display: flex; gap: 8px; justify-content: flex-end; padding: 10px 12px; border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1)); }
@media (prefers-reduced-motion: reduce) { .cdp-tab, .cdp-btn, .cdp-switch, .cdp-switch-thumb, .cdp-run-row, .cdp-input, .cdp-select { transition: none; } .cdp-qr-dialog[open] { animation: none; } }
`;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = css;
      document.head.appendChild(style);
    }

    // ---------- 工具函数 ----------
    async function apiJson(path, body) {
      const res = await fetch(API + path, body === undefined
        ? { method: 'GET' }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
      let data = null;
      try {
        data = await res.json();
      } catch {
        // 非 JSON 响应
      }
      if (!res.ok) {
        const message = (data && data.error) || `请求失败（HTTP ${res.status}）`;
        throw new Error(message);
      }
      return data;
    }

    // ---------- 工作区自动检测 ----------
    // 内联 dsh-api-session-controller/client/directories.ts 的纯读取逻辑
    // （该模块注释要求客户端插件内联，而非依赖其未发布的模块表行）。
    function projectedString(values, key) {
      if (values === undefined || values === null) return undefined;
      const value = Reflect.get(values, key);
      return typeof value === 'string' ? value : undefined;
    }

    // 从会话列表快照选出某 Session 的工作目录：
    // 投影 workingDirectory → 头部投影目录 → cwd。
    function selectSessionDirectory(state, sessionId) {
      if (!state || !sessionId) return undefined;
      const bySession = state.projectionsBySession;
      const byId = state.byId;
      return projectedString(bySession && bySession[sessionId] && bySession[sessionId].values, 'workingDirectory')
        ?? projectedString(byId && byId[sessionId] && byId[sessionId].projectionValues, 'workingDirectory')
        ?? (byId && byId[sessionId] && byId[sessionId].cwd);
    }

    // 工作区名称 = 目录路径最后一段（与 dsh-util-workspace-path 的 workspaceTitleOf 一致）。
    function workspaceNameOf(dir) {
      if (!dir) return '';
      const cleaned = String(dir).replace(/[\\/]+$/, '');
      const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
      return (idx >= 0 ? cleaned.slice(idx + 1) : cleaned) || String(dir);
    }

    const TYPE_LABELS = { auto: '自动检测', web: 'Web', miniprogram: '小程序' };
    const STATUS_LABELS = { running: '运行中', success: '成功', failed: '失败', cancelled: '已取消' };
    const STATUS_CLASS = { running: 'running', success: 'success', failed: 'failed', cancelled: 'cancelled' };

    // 本地时间 HH:MM:SS，用于日志行与「上次运行」时间戳。
    function formatClock(t) {
      if (!t) return '';
      const d = new Date(t);
      const p = (n) => String(n).padStart(2, '0');
      return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }

    // ---------- 侧边栏图标 ----------
    function PanelIcon(props) {
      const size = (props && props.size) || 16;
      return h(
        'svg',
        { viewBox: '0 0 64 64', width: size, height: size, 'aria-hidden': true, style: { display: 'block', pointerEvents: 'none' } },
        h('circle', { cx: 18, cy: 16, r: 7, fill: 'none', stroke: 'currentColor', 'stroke-width': 4 }),
        h('circle', { cx: 18, cy: 48, r: 7, fill: 'none', stroke: 'currentColor', 'stroke-width': 4 }),
        h('circle', { cx: 46, cy: 24, r: 7, fill: 'none', stroke: 'currentColor', 'stroke-width': 4 }),
        h('path', { d: 'M18 23 V41 M18 41 Q18 24 39 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 4, 'stroke-linecap': 'round' }),
        h('path', { d: 'M40 44 L56 52 L40 60 Z', fill: 'currentColor' }),
      );
    }

    // ---------- 开关（DSH Switch 几何：role=switch + aria-checked 驱动视觉） ----------
    // ---------- 微信 logo（小程序标识：双气泡轮廓 + 品牌绿 #07C160；眼睛用反向环绕在非零填充下成孔） ----------
    const WECHAT_BUBBLES_PATH = 'M6 28 C6 21.9 12.3 17 20 17 C27.7 17 34 21.9 34 28 C34 34.1 27.7 39 20 39 C19.1 39 18.2 38.93 17.4 38.78 L10 42.3 L11.9 36.1 C8.4 34 6 31.2 6 28 Z M25 16 C25 11.6 29.5 8 35 8 C40.5 8 45 11.6 45 16 C45 20.4 40.5 24 35 24 C34.3 24 33.6 23.94 32.9 23.82 L38.8 26.8 L37.2 22.2 C32.5 21.8 25 19.8 25 16 Z M13.9 24.8 a1.9 1.9 0 1 0 3.8 0 a1.9 1.9 0 1 0 -3.8 0 Z M22.3 24.8 a1.9 1.9 0 1 0 3.8 0 a1.9 1.9 0 1 0 -3.8 0 Z M30.2 13 a1.6 1.6 0 1 0 3.2 0 a1.6 1.6 0 1 0 -3.2 0 Z M36.8 13 a1.6 1.6 0 1 0 3.2 0 a1.6 1.6 0 1 0 -3.2 0 Z';
    function WeChatMark(props) {
      const size = (props && props.size) || 12;
      return h('svg', { viewBox: '0 0 48 48', width: size, height: size, 'aria-hidden': true, style: { display: 'block', marginRight: 4, flex: 'none' } },
        h('path', { fill: '#07C160', d: WECHAT_BUBBLES_PATH }),
      );
    }

    // ---------- 开关（DSH Switch 几何：role=switch + aria-checked 驱动视觉） ----------
    function Toggle(props) {
      const { checked, disabled, onChange } = props;
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        disabled: !!disabled,
        className: 'cdp-switch',
        onClick: () => { if (!disabled) onChange(!checked); },
      }, h('span', { className: 'cdp-switch-thumb' }));
    }

    // ---------- 项目配置表单（项目信息设置一次 + 部署信息按环境分别设置） ----------
    function ProjectForm(props) {
      const { draft, jobs, jobsError, workspace, onSave, onCancel, busy } = props;
      const [form, setForm] = useState(draft);
      useEffect(() => { setForm(draft); }, [draft]);
      const set = (patch) => setForm((f) => ({ ...f, ...patch }));
      const setDep = (env, patch) => setForm((f) => ({
        ...f,
        deployments: {
          ...(f.deployments || {}),
          [env]: { ...((f.deployments || {})[env]), ...patch },
        },
      }));
      const test = (form.deployments && form.deployments.test) || {};
      const prod = (form.deployments && form.deployments.prod) || {};
      const testOn = test.enabled !== false;
      const prodOn = !!prod.enabled;
      const showJob = form.type === 'web' || form.type === 'auto';
      const isWeb = form.type === 'web';
      const isMp = form.type === 'miniprogram';
      // Web 测试环境部署依赖推送：远程服务器要先从远程仓库拉取最新代码再构建，
      // 因此启用测试环境部署后推送为必选项并锁定。
      const pushLocked = isWeb && testOn;
      const isNew = !draft.id;
      const applyWorkspace = () => set({ path: workspace, name: workspaceNameOf(workspace) });
      return h('div', { className: 'cdp-form' },
        isNew && workspace && h('div', { className: 'cdp-form-row' },
          h('div', { className: 'cdp-hint', style: { flex: 1, minWidth: 200 } }, `已自动检测当前工作区：${workspace}`),
          h('button', { className: 'cdp-btn', onClick: applyWorkspace }, '填入工作区路径与名称'),
        ),
        // ---- 项目信息（设置一次） ----
        h('div', { className: 'cdp-section' },
          h('div', { className: 'cdp-section-title' }, '项目信息（设置一次）'),
          h('div', { className: 'cdp-form-row' },
            h('div', { className: 'cdp-field' },
              h('label', null, '项目名称'),
              h('input', { className: 'cdp-input', value: form.name, placeholder: '留空则用目录名', onChange: (e) => set({ name: e.target.value }) }),
            ),
            h('div', { className: 'cdp-field' },
              h('label', null, '项目类型'),
              h('select', { className: 'cdp-select', value: form.type,
                onChange: (e) => {
                  const type = e.target.value;
                  // 切换为 Web 且已启用测试环境部署：推送为必选，同步勾上。
                  set(type === 'web' && testOn
                    ? { type, deployments: { ...form.deployments, test: { ...test, push: true } } }
                    : { type });
                } },
                h('option', { value: 'auto' }, '自动检测'),
                h('option', { value: 'web' }, 'Web（Jenkins 部署）'),
                h('option', { value: 'miniprogram' }, '小程序（HBuilderX 编译）'),
              ),
            ),
            h('div', { className: 'cdp-field', style: { flex: 2 } },
              h('label', null, '项目路径（git 仓库根目录）'),
              h('input', { className: 'cdp-input', value: form.path, placeholder: '/Users/yourname/项目目录', onChange: (e) => set({ path: e.target.value }) }),
            ),
          ),
        ),
        // ---- 部署信息（按环境分别设置） ----
        h('div', { className: 'cdp-section' },
          h('div', { className: 'cdp-section-title' }, '部署信息（按环境分别设置）'),
          h('div', { className: 'cdp-deploy-block' },
            h('div', { className: 'cdp-deploy-head' },
              h('span', { className: 'cdp-deploy-name' }, '测试环境'),
              h('div', { className: 'cdp-spacer' }),
              h(Toggle, { checked: testOn, onChange: (v) => setDep('test', { enabled: v }) }),
            ),
            testOn && h('div', { className: 'cdp-deploy-body' },
              showJob && h('div', { className: 'cdp-form-row' },
                h('div', { className: 'cdp-field', style: { flex: 2 } },
                  h('label', null, 'Jenkins 构建任务（Web 部署）'),
                  h('select', { className: 'cdp-select', value: test.jenkinsJob || '', onChange: (e) => setDep('test', { jenkinsJob: e.target.value || '' }) },
                    h('option', { value: '' }, jobsError ? `自动匹配（任务列表不可用：${jobsError}）` : '自动匹配（按项目路径）'),
                    ...(jobs || []).map((j) => h('option', { key: j.jobName, value: j.jobName }, `${j.name}（${j.jobName}）`)),
                  ),
                ),
              ),
              h('div', { className: 'cdp-check' },
                h(Toggle, { checked: pushLocked ? true : !!test.push, disabled: pushLocked, onChange: (v) => setDep('test', { push: v }) }),
                h('span', null, pushLocked ? '提交后推送（Web 部署必需）' : '提交后推送（git push）'),
              ),
              h('div', { className: 'cdp-hint' }, isWeb
                ? 'Web 项目：部署前会先推送到远程，远程服务器拉取最新代码后再执行 Jenkins 构建。'
                : isMp
                  ? '小程序测试环境：编译前复制含 test 关键字的 env 文件到 env/env.js，再编译运行到微信开发者工具。'
                  : '自动检测类型：Web 走 Jenkins 构建，小程序编译运行到微信开发者工具。'),
            ),
          ),
          !isWeb && h('div', { className: 'cdp-deploy-block' },
            h('div', { className: 'cdp-deploy-head' },
              h('span', { className: 'cdp-deploy-name' }, '正式环境'),
              h('div', { className: 'cdp-spacer' }),
              h(Toggle, { checked: prodOn, onChange: (v) => setDep('prod', { enabled: v }) }),
            ),
            prodOn && h('div', { className: 'cdp-deploy-body' },
              h('div', { className: 'cdp-flow-hint' },
                h('div', { className: 'cdp-flow-title' }, '执行流程'),
                h('div', null, '提交 → 推送 → HBuilderX 编译到微信开发者工具 → 微信开发者工具 CLI 上传代码包（需微信开发者工具已登录）。'),
                h('div', null, '上传成功后打 tag（YYMMDD.HHmm）并推送；上传失败不打 tag。'),
              ),
            ),
          ),
        ),
        h('div', { className: 'cdp-form-row' },
          h('div', { className: 'cdp-spacer' }),
          h('button', { className: 'cdp-btn', onClick: onCancel, disabled: busy }, '取消'),
          h('button', { className: 'cdp-btn primary', onClick: () => onSave(form), disabled: busy || !form.path.trim() }, busy ? '保存中…' : '保存'),
        ),
      );
    }

    // ---------- 项目卡片 ----------
    function ProjectCard(props) {
      const { project, latestRun, onRun, onEdit, onDelete, onOpenLog, onPreviewQr, running, mode } = props;
      const dep = project.deployments || {};
      const test = dep.test || {};
      const prod = dep.prod || {};
      const testOn = test.enabled !== false;
      const prodOn = !!prod.enabled;
      const isWeb = project.type === 'web';
      const chips = [];
      chips.push(h('span', { key: 'type', className: 'cdp-chip' },
        project.type === 'miniprogram' ? h(WeChatMark, { size: 12 }) : null,
        TYPE_LABELS[project.type] || project.type));
      // 推送状态：测试环境勾选了推送，或 Web/正式环境引擎会强制推送时，卡片显示与运行行为一致。
      const effectivePush = !!test.push || isWeb || prodOn;
      chips.push(h('span', { key: 'push', className: `cdp-chip${effectivePush ? ' on' : ''}` }, effectivePush ? '推送' : '不推送'));
      if (!isWeb) {
        chips.push(h('span', { key: 'job', className: 'cdp-chip' }, test.jenkinsJob ? `任务 ${test.jenkinsJob}` : '任务自动匹配'));
      }
      if (testOn) chips.push(h('span', { key: 'test', className: 'cdp-chip on' }, '测试环境'));
      if (!isWeb && prodOn) chips.push(h('span', { key: 'prod', className: 'cdp-chip warn' }, '正式环境'));
      if (mode === 'deploy' && latestRun) {
        const time = latestRun.finishedAt || latestRun.startedAt;
        chips.push(h('span', {
          key: 'last',
          className: `cdp-chip ${STATUS_CLASS[latestRun.status] || ''}`,
        }, `上次：${STATUS_LABELS[latestRun.status] || latestRun.status}${time ? ` ${formatClock(time)}` : ''}`));
      }
      const deployActions = [];
      if (testOn) {
        deployActions.push(h('button', {
          key: 'run-test',
          className: 'cdp-btn primary',
          disabled: running,
          onClick: () => onRun(project, 'test'),
        }, running ? '运行中…' : '部署测试环境'));
      }
      if (!isWeb && prodOn) {
        deployActions.push(h('button', {
          key: 'run-prod',
          // 正式环境=发布操作:琥珀警示色并与测试按钮拉开间距,防止误点。
          className: 'cdp-btn warn',
          style: { marginLeft: 6 },
          disabled: running,
          onClick: () => onRun(project, 'prod'),
        }, running ? '运行中…' : '部署正式环境'));
      }
      if (!isWeb) {
        deployActions.push(h('button', {
          key: 'preview-qr',
          className: 'cdp-btn',
          disabled: running,
          onClick: () => onPreviewQr && onPreviewQr(project),
        }, '预览二维码'));
      }
      deployActions.push(latestRun && h('button', { key: 'log', className: 'cdp-btn', onClick: () => onOpenLog(latestRun) }, '查看日志'));
      return h('div', { className: 'cdp-card' },
        h('div', { className: 'cdp-card-top' },
          h('span', { className: 'cdp-card-name' }, project.name),
          h('div', { className: 'cdp-spacer' }),
        ),
        h('div', { className: 'cdp-card-path' }, project.path),
        h('div', { className: 'cdp-chips' }, ...chips),
        h('div', { className: 'cdp-card-actions' },
          mode === 'deploy'
            ? deployActions
            : [
                h('button', { key: 'edit', className: 'cdp-btn', onClick: () => onEdit(project) }, '编辑'),
                h('button', { key: 'delete', className: 'cdp-btn danger', onClick: () => onDelete(project) }, '删除'),
              ],
        ),
      );
    }

    // ---------- 日志视图 ----------
    function LogView(props) {
      const { run, lines, status, onCancel, onBack } = props;
      const logRef = useRef(null);
      const stickRef = useRef(true);
      useEffect(() => {
        const el = logRef.current;
        if (!el || !stickRef.current) return;
        el.scrollTop = el.scrollHeight;
      }, [lines]);
      const onScroll = useCallback(() => {
        const el = logRef.current;
        if (!el) return;
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }, []);
      return h(React.Fragment, null,
        h('div', { className: 'cdp-log-header' },
          h('button', { className: 'cdp-btn', onClick: onBack }, '← 返回运行列表'),
          h('span', { className: 'cdp-card-name' }, run.projectName),
          h('span', { className: `cdp-status ${STATUS_CLASS[status] || ''}` }, STATUS_LABELS[status] || status || '连接中…'),
          h('div', { className: 'cdp-spacer' }),
          status === 'running' && h('button', { className: 'cdp-btn danger', onClick: onCancel }, '取消运行'),
        ),
        h('div', { className: 'cdp-hint' }, run.projectPath),
        h('div', { className: 'cdp-log', ref: logRef, onScroll },
          lines.length === 0 && h('div', { className: 'cdp-hint' }, '等待日志…'),
          ...lines.map((line, i) => h('div', { key: i, className: 'cdp-log-line' },
            line.t != null && h('span', { className: 'cdp-log-time' }, `[${formatClock(line.t)}] `),
            line.text,
          )),
        ),
      );
    }

    // ---------- 预览二维码弹窗 ----------
    // 原生 <dialog> + showModal()：在浏览器顶层渲染，是真正的模态弹框，
    // 不受侧栏容器 overflow/transform 影响。仅「关闭」按钮可关闭：
    // Esc 由 cancel 事件拦截（preventDefault），遮罩点击不绑定关闭处理。
    function QrDialog({ qrcode, onClose, onRegenerate }) {
      const ref = useRef(null);
      const cbRef = useRef(null);
      cbRef.current = { onClose, onRegenerate };
      useEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        // 拦截 cancel 事件，阻止 Esc 关闭弹框。
        const handleCancel = (e) => { e.preventDefault(); };
        el.addEventListener('cancel', handleCancel);
        if (typeof el.showModal === 'function') {
          try { el.showModal(); } catch { /* 已打开时忽略 */ }
        }
        return () => {
          el.removeEventListener('cancel', handleCancel);
          if (el.open) {
            try { el.close(); } catch { /* ignore */ }
          }
        };
      }, []);
      return h('dialog', { ref, className: 'cdp-qr-dialog' },
        h('div', { className: 'cdp-qr-head' },
          h('span', { className: 'cdp-qr-title' }, '预览二维码'),
          h('span', { className: 'cdp-chip cdp-qr-proj' }, qrcode.project.name),
        ),
        h('div', { className: 'cdp-qr-body' },
          h('div', { className: 'cdp-qr-imgwrap' },
            !qrcode.loading && qrcode.image
              ? h('img', { className: 'cdp-qr-img', src: `data:${qrcode.mime};base64,${qrcode.image}`, alt: '预览二维码' })
              : null,
            qrcode.loading && h('div', { className: 'cdp-qr-loading' },
              h('div', { className: 'cdp-qr-spin' }),
              h('span', null, '正在生成预览二维码…（微信开发者工具处理中，通常十几秒到一分钟）'),
            ),
            !qrcode.loading && qrcode.error && h('div', { className: 'cdp-qr-fail' },
              h('svg', { viewBox: '0 0 44 44', width: 40, height: 40, 'aria-hidden': 'true' },
                h('rect', { x: 4, y: 4, width: 14, height: 14, rx: 3, fill: 'none', stroke: 'currentColor', strokeWidth: 2.5 }),
                h('rect', { x: 26, y: 4, width: 14, height: 14, rx: 3, fill: 'none', stroke: 'currentColor', strokeWidth: 2.5 }),
                h('rect', { x: 4, y: 26, width: 14, height: 14, rx: 3, fill: 'none', stroke: 'currentColor', strokeWidth: 2.5 }),
                h('rect', { x: 27, y: 27, width: 4.5, height: 4.5, rx: 1, fill: 'currentColor' }),
                h('rect', { x: 35.5, y: 27, width: 4.5, height: 4.5, rx: 1, fill: 'currentColor' }),
                h('rect', { x: 27, y: 35.5, width: 4.5, height: 4.5, rx: 1, fill: 'currentColor' }),
                h('rect', { x: 35.5, y: 35.5, width: 4.5, height: 4.5, rx: 1, fill: 'currentColor' }),
              ),
              h('span', null, '二维码生成失败'),
            ),
          ),
          qrcode.error && h('div', { className: 'cdp-qr-error' }, qrcode.error),
          h('div', { className: 'cdp-qr-sub' }, '微信扫码即可在手机上打开开发版小程序。二维码有效期较短，过期请重新生成；扫码人需是该小程序项目的成员。'),
        ),
        h('div', { className: 'cdp-qr-actions' },
          !qrcode.loading && qrcode.image && h('a', {
            className: 'cdp-btn',
            href: `data:${qrcode.mime};base64,${qrcode.image}`,
            download: `预览二维码-${qrcode.project.name}.${qrcode.mime === 'image/png' ? 'png' : 'jpg'}`,
          }, '保存图片'),
          h('button', { className: 'cdp-btn', onClick: () => { if (cbRef.current) cbRef.current.onClose(); } }, '关闭'),
          h('button', {
            className: 'cdp-btn primary',
            disabled: qrcode.loading,
            onClick: () => { if (cbRef.current) cbRef.current.onRegenerate(qrcode.project); },
          }, qrcode.loading ? '生成中…' : '重新生成'),
        ),
      );
    }

    // ---------- 面板主体 ----------
    function CommitDeployPanel(props) {
      const { sessionId, useSessions } = props || {};
      // 框架向 session 作用域的 tab body 注入 sessionId 与 useSessions；
      // 据此检测当前会话的工作区目录，用于「添加项目」时自动预填。
      const cwd = typeof useSessions === 'function'
        ? useSessions((sessions) => selectSessionDirectory(sessions, sessionId))
        : undefined;
      const [tab, setTab] = useState('deploy'); // tab 顺序：部署 | 日志 | 设置（设置置底）
      const [projects, setProjects] = useState([]);
      const [legacy, setLegacy] = useState([]); // 旧版全局项目配置（v1 迁移，未归属工作区）
      const [runs, setRuns] = useState([]);
      const [editing, setEditing] = useState(null); // 编辑中的项目草稿
      const [jobs, setJobs] = useState([]);
      const [jobsError, setJobsError] = useState('');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      // 预览二维码弹窗状态：{ project, loading, image, mime, error } | null
      const [qrcode, setQrcode] = useState(null);
      const qrSeqRef = useRef(0); // 请求序号：防止已关闭弹窗后被迟到响应重新打开
      // 当前日志视图
      const [activeRun, setActiveRun] = useState(null);
      const [logLines, setLogLines] = useState([]);
      const [runStatus, setRunStatus] = useState('');
      const lastSeqRef = useRef(0);
      const esRef = useRef(null);

      const refresh = useCallback(async () => {
        try {
          // 项目配置按工作区隔离：服务端按当前会话的工作区目录过滤。
          const ws = cwd ? `?workspace=${encodeURIComponent(cwd)}` : '';
          const [proj, runList] = await Promise.all([apiJson(`/projects${ws}`), apiJson(`/runs${ws}`)]);
          setProjects(proj.projects || []);
          setLegacy(proj.legacy || []);
          setRuns(runList.runs || []);
        } catch (e) {
          setError(e.message);
        }
      }, [cwd]);

      useEffect(() => {
        ensureStyles();
        refresh();
        return () => {
          if (esRef.current) {
            esRef.current.close();
            esRef.current = null;
          }
        };
      }, [refresh]);

      const loadJobs = useCallback(async () => {
        try {
          const data = await apiJson('/jenkins-jobs');
          setJobs(data.jobs || []);
          setJobsError(data.error || '');
        } catch (e) {
          setJobs([]);
          setJobsError(e.message);
        }
      }, []);

      const openEdit = useCallback((project) => {
        // 新增项目：自动检测当前工作区 —— 路径默认工作区路径，名称默认工作区名称。
        setEditing(project
          ? { ...project }
          : {
              id: null,
              name: cwd ? workspaceNameOf(cwd) : '',
              path: cwd || '',
              type: 'auto',
              deployments: {
                test: { enabled: true, push: false, jenkinsJob: null },
                prod: { enabled: false },
              },
            });
        loadJobs();
      }, [loadJobs, cwd]);

      const saveProject = useCallback(async (draft) => {
        setBusy(true);
        setError('');
        try {
          const data = await apiJson('/projects/save', { project: draft, workspace: cwd });
          setProjects(data.projects || []);
          setEditing(null);
        } catch (e) {
          setError(e.message);
        } finally {
          setBusy(false);
        }
      }, [cwd]);

      const deleteProject = useCallback(async (project) => {
        if (!window.confirm(`确定删除项目「${project.name}」的配置吗？（不会删除磁盘文件）`)) return;
        try {
          const data = await apiJson('/projects/delete', { id: project.id, workspace: cwd });
          setProjects(data.projects || []);
        } catch (e) {
          setError(e.message);
        }
      }, [cwd]);

      // 把旧版全局项目配置一键导入当前工作区（导入后仅本工作区可见）。
      const importLegacy = useCallback(async () => {
        setBusy(true);
        setError('');
        try {
          const data = await apiJson('/projects/import', { workspace: cwd });
          setProjects(data.projects || []);
          setLegacy([]);
        } catch (e) {
          setError(e.message);
        } finally {
          setBusy(false);
        }
      }, [cwd]);

      const closeStream = useCallback(() => {
        if (esRef.current) {
          esRef.current.close();
          esRef.current = null;
        }
      }, []);

      const openLog = useCallback((runId, meta) => {
        closeStream();
        lastSeqRef.current = 0;
        setLogLines([]);
        setRunStatus('running');
        setActiveRun(meta || { id: runId, projectName: '', projectPath: '' });
        const es = new EventSource(`${API}/stream?id=${encodeURIComponent(runId)}`);
        esRef.current = es;
        es.onmessage = (event) => {
          let data;
          try {
            data = JSON.parse(event.data);
          } catch {
            return;
          }
          if (data.type === 'line') {
            // 断线重连会整体回放，用序号去重。
            if (typeof data.seq === 'number' && data.seq <= lastSeqRef.current) return;
            if (typeof data.seq === 'number') lastSeqRef.current = data.seq;
            setLogLines((prev) => [...prev, { t: typeof data.t === 'number' ? data.t : null, text: data.text }]);
          } else if (data.type === 'status') {
            setRunStatus(data.status);
            es.close();
            if (esRef.current === es) esRef.current = null;
            refresh();
          }
        };
        es.onerror = () => {
          // 服务端在终态后主动关闭，浏览器可能重连；这里直接断开避免重复。
          es.close();
          if (esRef.current === es) esRef.current = null;
        };
      }, [closeStream, refresh]);

      const startRun = useCallback(async (project, env) => {
        const targetEnv = env === 'prod' ? 'prod' : 'test';
        // 正式环境部署属于发布操作（推送 + 上传代码包 + 打 tag），运行前先确认。
        if (targetEnv === 'prod'
          && !window.confirm(`项目「${project.name}」正在部署正式环境：本次将提交、推送、编译上传代码包到微信（发布体验版），上传成功后打 tag。是否继续？`)) {
          return;
        }
        setError('');
        try {
          const data = await apiJson('/run', { id: project.id, workspace: cwd, env: targetEnv });
          openLog(data.runId, { id: data.runId, projectName: project.name, projectPath: project.path });
          setTab('logs');
          refresh();
        } catch (e) {
          setError(e.message);
          // 若因「已有运行中任务」失败，直接打开该项目的运行日志。
          const runningRun = runs.find((r) => r.projectId === project.id && r.status === 'running');
          if (runningRun) {
            openLog(runningRun.id, { id: runningRun.id, projectName: project.name, projectPath: project.path });
            setTab('logs');
          }
        }
      }, [openLog, refresh, runs, cwd]);

      const cancelRun = useCallback(async () => {
        if (!activeRun) return;
        try {
          await apiJson('/run/cancel', { runId: activeRun.id });
        } catch (e) {
          setError(e.message);
        }
      }, [activeRun]);

      // 生成预览二维码：宿主路由（微信 CLI preview）→ 弹窗展示，可保存图片发给他人扫码。
      const openPreviewQrcode = useCallback(async (project) => {
        const seq = ++qrSeqRef.current;
        setQrcode({ project, loading: true, image: '', mime: 'image/jpeg', error: '' });
        try {
          const data = await apiJson('/preview-qrcode', { id: project.id, workspace: cwd });
          if (qrSeqRef.current !== seq) return;
          if (!data || !data.image) throw new Error('预览二维码生成失败');
          setQrcode({ project, loading: false, image: data.image, mime: data.mime || 'image/jpeg', error: '' });
        } catch (e) {
          if (qrSeqRef.current !== seq) return;
          setQrcode({ project, loading: false, image: '', mime: 'image/jpeg', error: e.message || '预览二维码生成失败' });
        }
      }, [cwd]);

      // 关闭弹窗：递增序号让在途的生成响应作废，避免迟到响应把已关闭的弹窗重新打开。
      const closeQrcode = useCallback(() => {
        qrSeqRef.current += 1;
        setQrcode(null);
      }, []);

      // 关闭当前日志视图：留在「日志」tab，回到运行历史列表。
      const closeLog = useCallback(() => {
        closeStream();
        setActiveRun(null);
        refresh();
      }, [closeStream, refresh]);

      const latestRunOf = useCallback((projectId) => runs.find((r) => r.projectId === projectId) || null, [runs]);
      const runningProjectIds = useCallback(() => new Set(runs.filter((r) => r.status === 'running').map((r) => r.projectId)), [runs]);
      const runningIds = runningProjectIds();

      const tabContent = (() => {
        if (tab === 'settings') {
          return h(React.Fragment, null,
            legacy.length > 0 && h('div', { className: 'cdp-legacy' },
              h('span', null, `检测到 ${legacy.length} 个旧版全局项目配置（未归属任何工作区）。`),
              h('div', { className: 'cdp-spacer' }),
              h('button', { className: 'cdp-btn', onClick: importLegacy, disabled: busy || !cwd }, cwd ? '导入到当前工作区' : '无法识别当前工作区'),
            ),
            h('div', { className: 'cdp-toolbar' },
              h('div', { className: 'cdp-hint' }, cwd ? `当前工作区：${cwd}` : '未识别到当前工作区'),
              h('div', { className: 'cdp-spacer' }),
              h('button', { className: 'cdp-btn primary', onClick: () => openEdit(null) }, '添加项目'),
            ),
            editing
              ? h(ProjectForm, {
                  draft: editing,
                  jobs,
                  jobsError,
                  workspace: cwd,
                  busy,
                  onSave: saveProject,
                  onCancel: () => setEditing(null),
                })
              : null,
            h('div', { className: 'cdp-list' },
              projects.length === 0 && !editing && h('div', { className: 'cdp-empty' }, '还没有配置项目，点击上方「添加项目」开始'),
              ...projects.map((p) => h(ProjectCard, {
                key: p.id,
                project: p,
                mode: 'settings',
                onEdit: openEdit,
                onDelete: deleteProject,
              })),
            ),
            h('div', { className: 'cdp-hint' }, '项目配置按工作区保存在 ~/.dsh/commit-deploy-projects.json，仅显示当前工作区的项目'),
          );
        }
        if (tab === 'deploy') {
          return h('div', { className: 'cdp-list' },
            projects.length === 0 && h('div', { className: 'cdp-empty' }, '还没有可部署的项目，请先在「设置」tab 添加'),
            ...projects.map((p) => h(ProjectCard, {
              key: p.id,
              project: p,
              mode: 'deploy',
              latestRun: latestRunOf(p.id),
              running: runningIds.has(p.id),
              onRun: startRun,
              onPreviewQr: openPreviewQrcode,
              onOpenLog: (r) => {
                openLog(r.id, { id: r.id, projectName: p.name, projectPath: p.path });
                setTab('logs');
              },
            })),
          );
        }
        // 日志 tab：有选中运行则显示实时日志，否则显示运行历史列表。
        if (activeRun) {
          return h(LogView, { run: activeRun, lines: logLines, status: runStatus, onCancel: cancelRun, onBack: closeLog });
        }
        return h('div', { className: 'cdp-list' },
          runs.length === 0 && h('div', { className: 'cdp-empty' }, '还没有运行记录，去「部署」tab 点击「部署测试环境」或「部署正式环境」开始'),
          ...runs.map((r) => h('div', {
            key: r.id,
            className: 'cdp-run-row',
            title: r.projectPath,
            onClick: () => openLog(r.id, { id: r.id, projectName: r.projectName, projectPath: r.projectPath }),
          },
            h('span', { className: 'cdp-run-name' }, r.projectName || r.projectId),
            r.env === 'prod' && h('span', { className: 'cdp-chip on' }, '正式环境'),
            h('span', { className: `cdp-chip ${STATUS_CLASS[r.status] || ''}` }, STATUS_LABELS[r.status] || r.status),
            h('div', { className: 'cdp-spacer' }),
            h('span', { className: 'cdp-hint' }, r.startedAt ? formatClock(r.startedAt) : ''),
          )),
        );
      })();

      return h('div', { className: 'cdp-root' },
        h('div', { className: 'cdp-header' },
          h('div', null,
            h('div', { className: 'cdp-title' }, '提交部署'),
            h('div', { className: 'cdp-subtitle' }, '按环境配置项目后一键提交、推送并部署（Web 走 Jenkins，小程序走 HBuilderX；正式环境上传代码包，成功后打 tag）'),
          ),
        ),
        h('div', { className: 'cdp-tabs' },
          ...[['deploy', '部署'], ['logs', '日志'], ['settings', '设置']].map(([id, label]) => h('button', {
            key: id,
            className: `cdp-tab${tab === id ? ' active' : ''}`,
            onClick: () => setTab(id),
          }, label)),
        ),
        error && h('div', { className: 'cdp-banner' },
          h('span', null, error),
          h('div', { className: 'cdp-spacer' }),
          h('button', { onClick: () => setError('') }, '×'),
        ),
        tabContent,
        qrcode && h(QrDialog, { qrcode, onClose: closeQrcode, onRegenerate: openPreviewQrcode }),
      );
    }

    // ---------- 右侧边栏 tab 定义 ----------
    // page 类型（无 patterns）：由指南页胶囊或 openTab(kind) 打开，一个 pane 内一页。
    const tabDefinition = {
      id: TAB_ID,
      kind: TAB_KIND,
      priority: 'extension',
      keepMounted: true,
      title: () => '提交部署',
      guide: [{
        id: 'open',
        order: 40,
        title: () => '提交部署',
        description: () => '配置项目，一键提交、推送并部署到测试环境（Web 走 Jenkins，小程序走 HBuilderX）',
        icon: PanelIcon,
      }],
    };

    return {
      name: 'dsh-bb-commit-deploy',
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        ensureStyles();
        // 阶段一：tab 类型本体注册进右侧边栏类型注册表（含指南页入口胶囊）。
        ctx.effect(
          () => ctx.get('sidebarRightTabs').register(tabDefinition),
          'dsh-bb-commit-deploy:type',
        );
        // 阶段二：tab body 注册进 keyed 槽 sidebar.right.pane.tab，键与定义 id 一致。
        ctx.effect(
          () => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
            { name: 'sidebar.right.pane.tab', key: TAB_ID },
            CommitDeployPanel,
          )),
          'dsh-bb-commit-deploy:body',
        );
      },
    };
  },
});
