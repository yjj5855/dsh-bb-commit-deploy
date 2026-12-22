// LLM 生成语义化提交信息（方案 1）+ 提交规范注入 agent 系统提示词（方案 2）。
// 依赖宿主服务（均可选）：
// - llm：@deepseek-ai/dsh-llm 的 LlmRuntime.stream(options: GenerateOptions): AsyncIterable<StreamChunk>
//   （GenerateOptions：provider/model/messages/system/maxTokens/signal 等；文本增量在 chunk.type === 'text-delta'）
// - agentDefaultModel：currentSelection() 返回 { provider, model, reasoningEffort? }，即用户当前选择的模型。
// 宿主缺少任一服务时 createLlmCommitMessage 返回 null，主流程降级为按改动文件生成的兜底信息。

// 提交信息格式规范（chinese-git-commit），作为一次性生成的 system 提示词。
export const COMMIT_MESSAGE_FORMAT = [
  '你是一名精通 Git 操作的工程师。根据给出的代码改动生成一条中文 Git 提交信息。',
  '',
  '## 提交信息规范',
  '- 标题：英文类型前缀（feat/fix/refactor/docs/style/test/chore 之一）+ 空格 + 中文描述；描述以动词开头（新增/修复/优化/调整/重构/更新等），标题总长不超过 50 字。',
  '- 正文按页面/目录分组：组名（页面名或目录名）单独一行，不加「- 」前缀；每个变更点单独一行，以「- 」开头并以动词（修复/新增/删除/优化/调整）开头，动词后空一格再接描述。',
  '- 标题与正文之间空一行；不同分组之间空一行。',
  '- 使用中文标点。',
  '',
  '## 输出要求',
  '- 只输出提交信息本身：不要任何解释、前言、结尾说明，不要用代码块包裹。',
  '- 不要包含 Co-Authored-By 行（由系统自动追加）。',
].join('\n');

// 注入 agent 系统提示词的提交规范（方案 2）。order 9500：位于可复用指令区末段
// （dsh-system-prompt SECTION_ORDERS：DELIVERABLE_FILE_REFERENCES 9000 之后、STRUCTURED_OUTPUT 9900 之前）。
export const COMMIT_PROMPT_SECTION = [
  '使用 git 提交代码时，提交信息遵循 chinese-git-commit 规范：',
  '1. 标题：英文类型前缀（feat/fix/refactor/docs/style/test/chore）+ 空格 + 以动词开头的中文描述，不超过 50 字。',
  '2. 正文按页面/目录分组：组名单独一行（不加「- 」前缀）；变更点以「- 修复/新增/删除/优化/调整」开头并空一格接描述；分组之间空一行，标题与正文之间空一行。',
  '3. 结尾追加一行 Co-Authored-By 标签。',
  '4. 调用 commit_and_deploy 工具时，把符合上述规范的提交信息作为 commitMessage 参数传入；',
  '   工具会把信息写入 .git/COMMIT_MSG_CN.txt 并用 git commit -F 提交（避免命令行中文编码问题）。',
  '5. 未提供 commitMessage 时工具会尝试用 LLM 按改动生成提交信息（宿主支持时），或退化为按改动文件生成的兜底信息。',
].join('\n');

const TRAILER_EMAIL = 'noreply@deepseek.com';
const MAX_DIFF_CHARS = 60000; // diff 注入上限（字符）
const MAX_FILE_LIST = 100; // 文件列表注入上限

// 一次性生成的用户提示词：改动文件列表 + diff（截断）。
function buildPrompt(files, diff) {
  const lines = ['请根据以下代码改动生成提交信息。', '', '## 改动文件'];
  for (const f of (files || []).slice(0, MAX_FILE_LIST)) lines.push(`- ${f}`);
  if ((files || []).length > MAX_FILE_LIST) lines.push(`- …等共 ${files.length} 个文件`);
  let text = diff && diff.trim() ? diff.trim() : '';
  if (!text) text = '（无 diff 内容，仅有文件列表）';
  if (text.length > MAX_DIFF_CHARS) text = `${text.slice(0, MAX_DIFF_CHARS)}\n…（diff 已截断）`;
  lines.push('', '## 改动内容', text);
  return lines.join('\n');
}

// Co-Authored-By 尾标签：署名实际生成模型（与技能约定一致，缺失时追加）。
function withTrailer(message, modelId) {
  if (/Co-Authored-By:/i.test(message)) return message;
  const name = modelId || 'DeepSeek Harness';
  return `${message}\n\nCo-Authored-By: ${name} <${TRAILER_EMAIL}>`;
}

// 创建提交信息生成器。宿主缺少 llm / agentDefaultModel 服务时返回 null。
// 生成器签名：async ({ files, diff, signal, onLog }) => string | null（null 表示不可用/失败，调用方降级）。
export function createLlmCommitMessage(ctx) {
  const reflect = ctx && ctx.reflect;
  if (!reflect || typeof reflect.get !== 'function') return null;
  const llm = reflect.get('llm', false);
  const modelService = reflect.get('agentDefaultModel', false);
  if (!llm || typeof llm.stream !== 'function') return null;
  if (!modelService || typeof modelService.currentSelection !== 'function') return null;

  return async function generateCommitMessage({ files, diff, signal, onLog = () => {} } = {}) {
    try {
      const selection = modelService.currentSelection();
      if (!selection || !selection.provider || !selection.model) {
        onLog('LLM 生成不可用：未找到模型选择');
        return null;
      }
      const stream = llm.stream({
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
        messages: [{ role: 'user', content: [{ type: 'text', text: buildPrompt(files, diff) }] }],
        system: COMMIT_MESSAGE_FORMAT,
        maxTokens: 1024,
        signal,
      });
      let text = '';
      let failure = '';
      for await (const chunk of stream) {
        if (chunk.type === 'text-delta') {
          text += chunk.text;
        } else if (chunk.type === 'finish') {
          const kind = chunk.reason && chunk.reason.kind;
          if (kind === 'aborted' || kind === 'error') {
            const info = chunk.reason && chunk.reason.failure;
            failure = (info && (info.message || info.code)) || kind || '未知错误';
          }
          break;
        }
      }
      if (failure) {
        onLog(`LLM 生成提交信息失败：${failure}`);
        return null;
      }
      const message = text.trim();
      if (!message) {
        onLog('LLM 生成提交信息失败：结果为空');
        return null;
      }
      return withTrailer(message, selection.model);
    } catch (e) {
      onLog(`LLM 生成提交信息异常：${e && e.message ? e.message : String(e)}`);
      return null;
    }
  };
}