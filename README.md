# 彻底删除对话 / Permanent conversation deletion

为 DeepSeek Harness（DSH）Web / Desktop 界面增加“彻底删除对话”选项的插件。

> **English:** A DeepSeek Harness (DSH) Web / Desktop plugin that adds a **Delete conversation permanently** action to the conversation row “...” menu and right-click menu. After a confirmation dialog, it stops related work and permanently removes the conversation's local logs, subagent logs, projection cache, search-index rows, and workspace/archive/pin records. This cannot be undone.

## 功能

- 在左侧对话行右侧的 **“...”** 菜单和 **右键菜单** 中增加 **“彻底删除对话”**。
- 点击后弹出确认框，再次确认后永久删除，**无法撤销**。
- 删除当前正在查看的对话后，自动切换到当前工作区的新建对话。
- 仅本地所有者可以执行删除，非所有者页面不会显示菜单项。

## 使用方式

1. 在 DSH 中打开左侧对话列表。
2. 打开任意对话行右侧的 **“...”** 菜单，或直接右键点击该对话行。
3. 选择 **“彻底删除对话”**。
4. 在确认框中点击 **“彻底删除”**。

## 删除范围

确认删除后，插件会一并清理：

- 该对话的全部本地会话日志文件（包括所有历史格式版本）；
- 其直接和间接的子代理对话日志；
- 搜索索引记录与投影缓存；
- 工作区归属、归档状态和置顶状态；
- 该对话关联的进行中回合、子代理、后台任务和定时任务（先停止，再删除）。

## 安装

本仓库是一个 DSH 本地 bundle 包（`@stdcharly/dsh-conversation-delete`），`package.json` 所在目录就是插件目录。

1. 将本仓库克隆或下载到本地：

   ```bash
   git clone https://github.com/stdCharly/dsh-conversation-delete.git
   ```

2. 在 DSH 的 **Plugins** 页面选择 **Add plugin**，选中本目录（即包含 `package.json` 的目录）。
3. 启用插件 **彻底删除对话 / Permanent conversation deletion**。
4. 刷新或重新打开 DSH 页面后即可在对话菜单中看到新选项。

开发与验证环境：**DSH NEXT 0.2.2-rc.5（Desktop profile）**。插件通过 DSH 的 bundle / patch 机制安装，不修改 DSH 安装目录。

## 注意事项与限制

- 当前仅支持内置 **JSONL** 会话存储。
- 消息中引用的附件采用内容寻址的全局附件存储，可能被其他对话共享，因此不会被连同对话一起删除。
- 已导出或已保存在其他位置的文件（例如导出的会话日志、工作区里的产物文件）不属于对话记录，不会被删除。
- 如果启用了“将会话日志上传到 DeepSeek”功能，已上传到远端的副本不会因本地删除而撤回。
- 关闭插件只移除“彻底删除对话”菜单项，不会恢复已删除的对话。
- 实时对话的停止依赖当前 DSH 版本的 Agent 生命周期机制；升级 DSH 后如遇无法停止对话的报错，请先停止该对话的运行任务，或更新插件。

## 目录结构

```text
.
├── package.json          # DSH bundle 与客户端模块声明
├── cordis.patch.yml      # 向 profile 插入 Host 插件行
├── index.js              # Host 端：停止任务、释放运行时、删除日志/缓存/索引/工作区记录
├── client.js             # Client 端：菜单项、确认框、图标与删除后的界面刷新
├── locale/               # 插件管理器显示的中英文元数据
├── icon.svg              # 插件图标
├── LICENSE
└── README.md
```

## 开发说明

本插件不需要构建步骤，Host 端与 Client 端均为原生 JavaScript：

- Host 端注册一个仅限本地所有者的精确 `/api/conversation-delete/delete` POST 路由，并实现 `conversationDelete.deleteSession(sessionId)`。
- Client 端通过共享的 `ctx.contextMenus` 注册 session 菜单项，通过 `shell.overlay` 渲染确认框。
- 修改文件后，可在 DSH 中禁用再启用该插件以重新加载；安装的是本地目录时无需重新安装。
