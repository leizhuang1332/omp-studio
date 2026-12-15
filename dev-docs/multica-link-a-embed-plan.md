# 链路 A 开发计划：Multica 页面嵌入

状态：待实施
范围：页面嵌入（全局页面与左侧导航入口、固定浏览空间、URL 配置读取、预览 fixture、测试）
不包含：链路 B 的 issue 面板与 CLI 控制、链路 C2 的任务认领。

## 1. 源码结论

以下结论决定实现方式：

- Dock 面板在 `apps/renderer/src/dock/types.ts` 的 `PANEL_IDS` 注册，标题在 `apps/renderer/src/panels/registry.ts` 的 `WORKBENCH_PANELS`，中文标题在 `PANEL_ZH_LABELS`。
- 菜单分类在 `apps/renderer/src/dock/toolGroups.ts`，工具文案在 `apps/renderer/src/dock/DockLauncher.tsx` 的 `TOOL_COPY`。
- 面板内容通过 `apps/renderer/src/workbench/WorkbenchCanvas.tsx` 的 `PanelRegistration` 挂载。
- 托管浏览器按 `sessionId` 分组，任意字符串都可作为 key；页面持久化在 `apps/desktop/src/managed-browser-store.ts`。`create` 支持 `app: "embedded"`。
- 浏览空间已有 `space-create`，但随机 ID 且不幂等，位置在 `apps/desktop/src/managed-browser.ts` 与 `managed-browser-store.ts`。需要增加 `space-ensure`。
- `ManagedBrowserPane` 自带工具栏、控制权切换、下载、错误态，可直接复用。
- 预览模式走 `apps/renderer/src/preview/managedBrowserPreview.ts` 的假后端；真实模式走 `globalThis.ompStudioChrome.managedBrowser`。
- Multica Web 返回 `X-Frame-Options: SAMEORIGIN`，因此必须使用 `WebContentsView`，不能使用 iframe；现有托管浏览器已满足。
- 当前没有应用级 URL 配置查询，需要补一个最小语义查询。

## 2. 总体设计

新增全局页面 `multica`，入口在左侧导航「工作台」组，与「工作台 · 对话」「工作台 · 无限画布」并列；打开后占据页头以下整个内容区。

- 浏览器 session ID：`multica`（模块常量）。
- 浏览空间 ID：`multica`，名称 `Multica`。
- 页面创建：`session.create(appUrl, { spaceId: "multica", app: "embedded" })`。
- 页面渲染：`ManagedBrowserPane`，复用现有工具栏、地址栏、控制权切换、下载与错误页。
- 路由与页面：`WorkspaceRoute` / `PageRoute` 增加 `multica`，`NavRail` 增加 workbench 组按钮，`SECONDARY_META` 提供标题与图标。

## 3. 工作分解

### P0：URL 配置查询（0.5 天）

新增 `multica.appUrl.get` 查询，只读，不引入 CLI 子进程。

落点：

- 新增 `packages/client-contract/src/multica.ts`：

```ts
export interface MulticaAppUrlReadModel {
  readonly url: string | null;
  readonly source: "env" | "cli-config" | "desktop-config" | null;
  readonly error?: string;
}
```

- `packages/client-contract/src/operations.ts` 的 `QueryInputMap` 增加 `"multica.appUrl.get": EmptyInput`。
- 同文件的 `QueryResultMap` 增加对应结果。
- `packages/host-client-api/src/services.ts` 新增 `HostMulticaService`，当前只包含 `appUrl`。
- 新增 `packages/host-client-api/src/facade/multica.ts`，实现 `handlesQuery` 与 `query`；在 `packages/host-client-api/src/facade.ts` 的 domain 列表注册，并在 context options 增加 `multica?`。
- 新增 `apps/desktop/src/multica-app-url.ts`：
  - 解析顺序：`MULTICA_APP_URL` → `~/.multica/config.json` 的 `app_url` → `~/.multica/desktop.json` 的 `appUrl`。
  - 只读取 URL 字段，绝不读取或返回 token。
  - 只接受 `http:` / `https:`；其他值返回 `error` 与 `url: null`。
  - 文件不存在或 JSON 损坏时返回 `url: null` 和可读错误，不抛出。
- 在 `apps/desktop/src/host-factory.ts` 创建服务并注入。服务没有子进程，不需要额外清理。

测试：

- 新增 `apps/desktop/test/multica-app-url.test.ts`，覆盖：env 优先、CLI 配置回退、desktop 配置回退、缺失、坏 JSON、非 http 拒绝、结果序列化不含 token。

### P1：`space-ensure` 动作（0.5 天）

- `packages/studio-protocol/src/contracts/managed-browser.ts` 的命令联合增加：

```ts
| { action: "space-ensure"; spaceId: string; name: string }
```

- `apps/desktop/src/managed-browser-store.ts` 增加 `ensureSpace(spaceId, name)`：按 ID 查找，存在则更新名称，不存在则创建固定 ID。
- `apps/desktop/src/managed-browser.ts` 的命令分支调用它；`spaceId` 与 `name` 必须非空，否则抛现有错误文案。
- 预览后端 `applyPreviewBrowserCommand` 增加同动作的本地实现，避免预览下落到未知分支。

测试：

- store 幂等：连续两次调用只产生一个空间。
- 空名称被拒绝。

### P2：全局页面（1.5 天）

路由注册：

- `apps/renderer/src/conversationWorkspace/model.ts` 的 `WorkspaceRoute` 增加 `"multica"`。
- `apps/renderer/src/SecondaryPage.tsx` 的 `PageRoute`、`isAppRoute`、`pageOrder` 增加 `multica`。
- `apps/renderer/src/workbench/shellState.ts` 的 `KNOWN_ROUTES`、`isSecondary`、`SECONDARY_META` 增加 `multica`。
- `apps/renderer/src/NavRail.tsx` 的 `NavRailRoute` 与 `NAV_RAIL_ITEMS` 增加 workbench 组条目 `{ route: "multica", icon: "globe", labelKey: "nav.multica" }`。
- `apps/renderer/src/secondaryPanels.ts` 增加惰性 `MulticaPage` 并登记 `preloadPage`。
- `apps/renderer/src/workbench/AppShell.tsx` 的页面分支渲染 `<MulticaPage client={fileTargets.client(executionTarget.id)} />`。
- `apps/renderer/src/i18n/locales/{zh,en}.ts` 增加 `nav.multica`。
- `apps/renderer/src/multica/multica.css` 让 `.page-body[data-route="multica"]` 取消内边距并撑满高度。

新增 `apps/renderer/src/multica/MulticaPage.tsx`：页头以下的整页容器，内容为 `MulticaPagePane`。

新增 `apps/renderer/src/multica/MulticaPagePane.tsx`：

- 常量：`MULTICA_BROWSER_SESSION = "multica"`、`MULTICA_SPACE_ID = "multica"`、`MULTICA_SPACE_NAME = "Multica"`。
- 读取 `multica.appUrl.get`；加载中显示 Loading；`url === null` 时显示配置说明，不伪造地址。
- 非预览模式：
  - `useChatBrowser(MULTICA_BROWSER_SESSION)` 取浏览器 session 与快照，与 `ManagedBrowserPane` 共用同一个 hub。
  - 首次读取后执行 `space-ensure`，然后在空间中查找页面：
    - 有页面：渲染 `ManagedBrowserPane`。
    - 无页面：`create(url, { spaceId, app: "embedded" })`，用 `attempted` ref 记录已尝试的 URL，避免 StrictMode 双建与关闭后自动重开。
  - API 不可用：显示“当前连接不支持内置浏览器”。
  - 创建失败：显示错误态与重试入口，保留 URL。
- 预览模式：
  - 渲染 `apps/renderer/src/preview/MulticaPagePreview.tsx` 静态演示页，带“演示”标记；`marks === false` 时不显示标记。
  - 不写 Host、不调真实 API、不创建页面。
- 页面关闭后：全局页面保留，回到“未打开页面”态，可以重新打开同一 URL。
- 完整退出应用后：页面由 store 持久化恢复为 `released`，沿用 `ManagedBrowserPane` 的 Reload 语义。

国际化：

- 所有新增文案同时提供中英文：面板标题、菜单说明、加载、未配置、API 不可用、创建失败、重试、关闭后空态、ARIA。
- 使用 `useI18n().resolvedLanguage`，不在模块加载时固定语言。
- 运行现有 `i18n.test.ts`；在同一挂载页面执行 `zh → en → zh` 验收。

### P3：验证与收口（1 天）

自动检查：

- `npm run check -- --fast`：架构、选择器、动效、类型。
- `npm run check -- --only renderer`。
- Desktop 新测试：先构建，再运行 `node --test dist/test/multica-app-url.test.js`。
- Renderer 新测试：`npx vitest run src/multica`。

手工验收：

1. 无 `MULTICA_APP_URL` 且 CLI 配置存在时，页面自动打开 Multica。
2. 首次 Feishu 登录，重启应用后仍保持登录。
3. 页面内可编辑、可下载、可切换“Agent/我”。
4. 关闭页面后切到其他页再回来，页面与登录态保留。
5. 完整退出应用再启动，页面恢复并显示 Reload。
6. 预览模式显示演示页，不访问网络；关闭标记后无“演示”字样。
7. 中英文切换不重启、不重置页面。

## 4. 关键实现约束

- 不新增 iframe，不改 `will-navigate` 的 http/https 放行。
- 不把 token 写进 URL、日志或错误消息。
- 不新增第二套预览开关；预览判断仍走 `usePreviewMode()`。
- 不新增 Host 侧输入校验器；`space-ensure` 只在桌面命令处理处做非空检查。
- 不修改 Runtime overlay、接缝补丁或 `PREVIEW_MODE_SWITCH_ENABLED`。
- 面板内容不使用 `dangerouslySetInnerHTML`。

## 5. 风险

1. 预览后端不一致：`ManagedBrowserPane` 内部通过 `useChatBrowser` 走预览 hub；预览模式下不要渲染它，直接使用静态演示页。
2. 多窗口重复建页：固定 session ID 被两个窗口共享；用 `creating` ref 加建后重读 `activePageId` 收口，`space-ensure` 保证幂等。
3. SurfaceContext 可用性：工作台已提供；Chat 模式先不开放（不设置 `chatCompatible`）。
4. CLI 配置地址可能过期：A 阶段只读；B 阶段增加 `multica.appUrl` 设置覆盖。
5. 关闭页面语义：`browser-page-close` 会删除布局项；全局页面始终存在，显示可重开的空态。

## 6. 工作量

P0 0.5 天 + P1 0.5 天 + P2 1.5 天 + P3 1 天，合计约 3–4 天。
