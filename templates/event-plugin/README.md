# Antumi 事件插件模板：评审提醒

一个能用的小插件：任务进入「评审」时，向你填写的 webhook 发一条消息；可选「任务完成时也通知」。它示范了 Antumi 插件的几个部分：

- **设置**：`manifest.json` 的 `contributes.settings` 声明一个 `secret`（webhook 地址，只保存、不回显）和一个开关；值随每次调用交给后台（`context.secrets`、`context.settings`）。
- **事件**：`task.statusChanged`。事件只带任务 ID，任务标题用 `context.host.call('tasks.get', …)` 去取，所以访问清单里要有 `tasks:read`，并写明理由。
- **命令**：「发送测试消息」出现在搜索面板；「通知这个任务」出现在搜索面板和任务的菜单里，从任务菜单运行时 `args.target` 就是那个任务。
- **错误**：缺少设置、webhook 拒绝等预期问题抛 SDK 的 `PluginError`，消息原样显示给用户，所以消息里不能出现 webhook 地址。

访问清单是如实的：只向 Antumi 要 `tasks:read`；不联网到固定站点，但会访问用户填的地址，所以写 `networkFromSettings: true`。

## 使用

```sh
npm install ./vendor/antumi-plugin-sdk-0.10.0.tgz   # SDK 发布到 npm 前；之后 npm install 即可
npm install
npm run check
```

`vendor/` 里的 SDK 包从 Antumi 主仓库生成，做法见 [插件开发指南](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md)。`npm run check` 依次做类型检查、测试（用假的宿主和假的 `fetch`，不联网）和打包，得到 `dist/plugin/` 和带版本号的 ZIP。在「设置 → 插件 → 从其他位置安装」选其一安装，到插件的设置里填 webhook 地址，再在搜索面板运行「发送测试消息」。

## 改成你自己的

- 消息格式是 `{"text": "…"}`，Slack 的 incoming webhook 直接可用；其他平台改 `src/notify.ts` 里的请求体。
- 改 `manifest.json` 的插件 ID、名称和版本（`package.json` 的版本要相同），`engines.antumi` 写成你验证过、带这些功能的 Antumi 版本范围。
- 事件是尽力投递的：Antumi 重启时排队中的事件会丢，所以需要一条不漏的提醒，应该再声明一个 `schedules` 定时触发，去查任务列表对账。
