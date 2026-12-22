# 提交与部署（dsh-bb-commit-deploy）

把「提交代码」和「编译部署测试环境」整合为一键操作：

- **右侧边栏标签页「提交部署」**：面板分「部署 / 日志 / 设置」三个 tab（设置置底）——设置里配置项目（路径、类型、是否推送、是否部署、Jenkins 任务），部署里点「一键运行」，日志 tab 实时显示执行输出，可中途取消、回看历史运行；任务结束弹系统通知（点「关闭」才消失）。
- **Agent 工具 `commit_and_deploy`**：同样的流程供 agent 调用。

## 功能

- **提交代码**：遵循 `chinese-git-commit` 规范——把中文提交信息写入 `.git/COMMIT_MSG_CN.txt`，用 `git commit -F` 提交，完成后清理。未提供提交信息时，由当前会话的模型（`ctx.llm`，与主对话同 provider/model）读取 `git diff` 与未跟踪文件，按规范自动生成提交信息；LLM 不可用或生成失败时回退为按改动文件生成的兜底信息（动词开头标题 + 按目录分组的正文）。diff 仅作为生成输入，不写入日志流，避免大量改动淹没日志。可选 `git push`。
- **部署**，按项目类型与环境自动区分：
  - **Web 项目**：调用桌面「Jenkins 构建」（`jenkins-build-gui --cli <任务>`）部署测试环境。
  - **小程序项目**，按项目配置的部署环境区分：
    - **测试环境（默认）**：编译前先把 `env/` 目录下文件名含 `test` 的环境配置复制为 `env/env.js`（找不到则跳过，不阻塞；复制结果写入运行备注，持久显示、不受日志行数上限影响），再调用 HBuilderX CLI（`launch mp-weixin --project <目录>`）编译并运行到微信开发者工具查看测试。`launch` 是监听模式（编译完成后进程不退出），插件以「编译产物写入 `unpackage/dist/dev/mp-weixin` 并稳定」判定编译完成，随后停止 CLI 进程（HBuilderX 会随之结束编译会话）；输出出现编译失败标记会提前判失败，不必等超时。
    - **正式环境**：复制含 `prod` 关键字的环境文件到 `env/env.js`，HBuilderX 编译完成后自动调用微信开发者工具 CLI（`upload --project <编译产物目录> -v <版本号> -d 正式环境`）上传代码包（发布体验版）。版本号取北京时间 `YYYYMMDD.HHmm`；需微信开发者工具已登录且开启服务端口。上传前插件会弹确认框；编译失败则不尝试上传。**上传成功后**才打版本 tag（`YYMMDD.HHmm`）并推送到远程——上传失败不打 tag，避免 git 记录里留下假 tag；打 tag 失败不影响已完成的上传（备注提示，可手动补打）。

## 右侧边栏面板

面板顶部为「部署 / 日志 / 设置」三个 tab（默认进入「部署」）：

1. 打开右侧边栏，在指南页点「提交部署」入口胶囊（或直接以 `commit-deploy` 标签打开）。tab 顺序为「部署 / 日志 / 设置」，默认进入「部署」。
2. **设置 tab**：管理项目配置。「添加项目」自动检测当前工作区（路径默认工作区路径、名称默认工作区名称）；填写项目名称、项目路径（git 仓库根目录，保存时校验）、项目类型（自动检测 / Web / 小程序）、部署环境（仅小程序：测试环境编译运行 / 正式环境编译并上传代码包）、是否推送、是否部署；Web 项目可选择「Jenkins 构建」任务（留空按项目路径尽力自动匹配）。卡片可编辑、删除。若检测到旧版（v1）全局项目配置，显示提示条可一键导入当前工作区。
3. **部署 tab**：项目卡片点「一键运行」：按该项目配置执行 提交（→推送→部署），自动切到「日志」tab 实时显示输出，运行中可「取消运行」；小程序正式环境项目运行前会弹确认框（上传代码包属于发布操作）。卡片显示类型/推送/部署/环境/任务配置与上次运行结果（含时间）。「查看日志」回看该项目最近一次运行。任务结束（成功/失败）时会弹出 macOS 系统对话框通知，**必须点击「关闭」才会消失**（失败带提示音；取消不打扰）。
4. **日志 tab**：运行历史列表（项目名、状态、开始时间），点击任意一条查看完整日志；正在查看的运行实时追加输出。

项目配置**按工作区隔离**保存在 `~/.dsh/commit-deploy-projects.json`（v2 格式，受 `$DSH_HOME` 影响），面板只显示当前工作区配置的项目；旧版 v1 全局配置首次读取时作为「未归属工作区」的 legacy 呈现，可一键导入。配置文件修改即时生效，无需重启。

## 工具参数 `commit_and_deploy`

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `projectPath` | string | 是 | 项目目录绝对路径（git 仓库根目录） |
| `commitMessage` | string | 否 | 中文提交信息；留空则由 LLM 根据改动生成（见下），LLM 不可用时按改动文件生成兜底信息 |

## 提交信息生成

- 留空 `commitMessage` 时，插件把改动文件列表、`git diff` 与未跟踪文件交给当前会话模型，按 `chinese-git-commit` 规范生成提交信息（类型前缀标题、页面分组正文、动词开头变更点），并自动追加 `Co-Authored-By` 尾标签。
- 提交规范同时通过 `systemPrompt` 注入当前 agent 的系统提示词（order 9500），使 agent 手写提交时也遵循同一规范。
- LLM 不可用、生成失败或超时（`finish` 为 `error`/`aborted`）时自动降级为兜底信息，不阻塞提交。
| `push` | boolean | 否 | 提交后是否 `git push`，默认 `false` |
| `deploy` | boolean | 否 | 提交后是否部署，默认 `true`；`false` 则只提交 |
| `projectType` | `web` \| `miniprogram` | 否 | 留空自动检测（有 `pages.json`/`manifest.json`/`project.config.json` 判为小程序） |
| `jenkinsJob` | string | 否 | Web 项目的 Jenkins 任务（显示名或 job_name）；留空按项目名自动匹配，匹配不到会返回可用任务列表 |
| `env` | `test` \| `prod` | 否 | 小程序部署环境：`test` 编译运行到微信开发者工具（默认）/ `prod` 编译后上传代码包、上传成功后打 tag（发布体验版）；Web 项目不区分环境 |

## 项目类型判定

- 含 `project.config.json`、`pages.json` 或 `manifest.json`（含 `src/` 下）→ 小程序项目。
- 否则（如有 `package.json`）→ Web 项目。

## 依赖的外部程序

- **Jenkins 构建**：默认 `~/jenkins-remote-build/Jenkins 构建.app`，配置读取同目录 `settings.json`（仅取任务 name/job_name，不读取/暴露 token）。
- **HBuilderX**：`/Applications/HBuilderX.app/Contents/MacOS/cli`。
- **微信开发者工具**（仅小程序正式环境上传）：`/Applications/wechatwebdevtools.app/Contents/MacOS/cli`，需 IDE 已登录并开启服务端口。
- **git**：系统 PATH 中的 `git`。

可用环境变量覆盖路径：`JENKINS_GUI_PATH`（或 `WECOM_JENKINS_GUI`）、`JENKINS_GUI_CONFIG`、`HBUILDERX_CLI`（或 `WECOM_HBUILDERX_CLI`）、`WECHAT_DEVTOOLS_CLI`。

## 内部结构

- `index.js`：宿主侧——注册工具 + `/api/commit-deploy/*` HTTP 路由（项目配置 CRUD、Jenkins 任务列表、启动/取消运行、SSE 日志流）。
- `client.js`：客户端侧——右侧边栏「提交部署」标签页（React，无构建；以 page 类型 tab 注册进 `sidebarRightTabs`，body 注册进 `sidebar.right.pane.tab` 槽）。
- `lib/core.js`：共享执行引擎（提交→推送→部署，正式环境 tag 在上传成功后才打，日志逐行回调，支持取消）。
- `lib/git.js`：spawn 流式 git 操作。
- `lib/deploy.js`：Jenkins / HBuilderX / 微信开发者工具部署。子进程独立进程组、整组终止；退出宽限兜底（防管道被孙进程持有导致永不收尾）；小程序「编译产物写入」完成检测 + 失败标记提前判负；正式环境编译成功后接微信 CLI 上传（版本号北京时间 `YYYYMMDD.HHmm`）。
- `lib/llm.js`：提交信息 LLM 生成（`ctx.llm.stream`，缺失/失败降级兜底）与提交规范 system prompt 注入。
- `lib/projects.js`：`~/.dsh/commit-deploy-projects.json` 读写（v2 按工作区分桶 + v1 legacy 迁移）。
- `lib/runs.js`：运行登记、日志缓冲、SSE 订阅、取消控制。
- `lib/notify.js`：任务结束系统通知——osascript `display dialog` 系统模态框（必须点「关闭」），detached 派发不阻塞宿主，仅 macOS。

## 安装 / 更新

获取方式：`git clone https://github.com/yjj5855/dsh-bb-commit-deploy.git`，再通过 `plugin_manager` 的 `install_bundle` 安装本目录（需用户批准）。宿主侧改动需重启 DSH；客户端改动重启后刷新页面生效。
