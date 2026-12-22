// 系统通知：运行结束（成功/失败）时弹出 macOS 系统对话框，用户点击「关闭」后才消失。
// 用 osascript 的 display dialog（真正的系统级模态提示，不依赖 DSH 窗口是否在前台）；
// 以 detached 子进程方式派发，不阻塞宿主；文本经 argv 传入，无需转义引号/换行。
// 非 macOS 平台静默跳过。
import { spawn } from 'node:child_process';

// AppleScript：argv[1]=消息文本，argv[2]=标题，argv[3]=图标（note|stop）。
const DIALOG_SCRIPT = [
  'on run argv',
  '  set dialogMessage to item 1 of argv',
  '  set dialogTitle to item 2 of argv',
  '  set dialogIcon to item 3 of argv',
  '  if dialogIcon is "stop" then',
  '    beep 1',
  '    display dialog dialogMessage with title dialogTitle buttons {"关闭"} default button 1 with icon stop',
  '  else',
  '    display dialog dialogMessage with title dialogTitle buttons {"关闭"} default button 1 with icon note',
  '  end if',
  'end run',
].join('\n');

// 运行终态通知。status: 'success' | 'failed'；其余状态（如 cancelled）不通知。
export function showRunNotice({ projectName, status, summary, error }) {
  if (process.platform !== 'darwin') return;
  if (status !== 'success' && status !== 'failed') return;
  const ok = status === 'success';
  const title = ok ? '提交部署完成' : '提交部署失败';
  const lines = [];
  if (projectName) lines.push(`项目：${projectName}`);
  if (summary) lines.push(summary);
  if (!ok && error) lines.push(`错误：${error}`);
  if (!lines.length) lines.push('任务已结束');
  try {
    const child = spawn('osascript', ['-e', DIALOG_SCRIPT, lines.join('\n'), title, ok ? 'note' : 'stop'], {
      detached: true,
      stdio: 'ignore',
    });
    // 通知失败（如 osascript 不可用）不影响主流程。
    child.on('error', () => {});
    child.unref();
  } catch {
    // 忽略：通知是尽力而为的增强，不能影响运行收尾。
  }
}