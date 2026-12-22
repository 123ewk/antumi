# 豆包 CLI

Antumi 通过官方 `doubao acp serve`（`@bytedance/doubao-cli`）接入豆包 CLI，复用通用 ACP driver。

## 运行要求

- 安装豆包 CLI：`npm install -g @bytedance/doubao-cli`，也可从「设置 → 外部智能体」一键安装。
- 在终端运行 `doubao login` 登录，或在「设置 → 账号」的豆包一栏点击「登录」。
- 豆包 CLI 底层依赖本机共享服务，因此 Antumi 只管理本机单个豆包账号，不做多账号切换。

## 额度余额（仅 Windows）

在 Windows 上，Antumi 通过只读读取本机豆包 CLI 登录态（`%LOCALAPPDATA%\doubao_cli\doubao-cli-pc-login` 下的 `device` 与 `<user_id>/session`，格式为 `DCSW1` + Windows DPAPI 密文），在短生命周期 PowerShell 子进程中离线解密 Cookie（仅保留在内存、不落盘、不写回任何 CLI 文件），向 `POST https://www.doubao.com/alice/commerce/sale/subscription/quota/summary/` 查询当前可用额度余额（`quota_remaining_amount`）与订阅方案（`current_subscription.display`）。

- 余额作为钱包读数显示在「设置 → 账号」和桌面端底栏，不参与自动例程的按周期额度排序。
- 在非 Windows 平台或本机未登录时静默退回，不显示猜测值，也不影响对话。

## 每日签到（仅 Windows，默认关闭）

豆包每天可以签到领积分。「设置 → 账号」的豆包一栏提供「启用豆包签到」总开关，**默认关闭**。关着时 Antumi 不为签到读取或解密任何登录信息，也不读取桌面端文件，不调用签到接口。打开后，已登录的豆包本机账号下会显示「今日签到」与「每天自动签到」开关（同样**默认关闭**）：

- **授权跟着登录的用户走**：打开「每天自动签到」时，core 会将开关绑定到当前登录的 `user_id`；切换为其他豆包账号登录时，不会替新账号自动签到。
- **手动和自动共用一份状态**：账号页手动签到与后台自动签到共用同一份缓存，签到成功后通过 `accounts.checkinChanged` 实时更新页面，并立即刷新可用额度余额。
- **按日调度**：自动签到在 core 启动 30 秒后首次检查，之后按上海时间（`Asia/Shanghai`）次日零点加 0–15 分钟随机延迟调度。

签到调用的是豆包桌面端使用的私有接口，并非豆包面向第三方开放的接口，用程序代签可能违反其服务条款，是否开启由用户自行决定：

1. 只读查询：`POST /alice/user/launch` 获取活动组 `campaign_group_code`（默认 `pc_incentive_task_mvp_v3`）→ `POST /alice/ug/campaign/v3/detail/` 读取 `daily_signin` 任务的 `checked_in_today` 与 `continuous_days`。
2. 签到提交：依次请求 `POST /alice/ug/campaign/landing/get`（取当日卡片 `card_id` / `button_id`）→ `POST /alice/ug/campaign/landing/report`（点击埋点，带 `a_bogus` 签名）→ `POST /alice/ug/campaign/landing/checkin`（body `{"scene":"<campaign_group_code>"}`，带 `msToken` 与 `a_bogus` 签名），成功后回查 `v3/detail/` 确认。
3. **不打包第三方闭源 SDK、不编造设备参数**：
   - Antumi 仓库不包含任何豆包私有 SDK。签到签名时，core 运行时只读解析本机豆包桌面端 `%LOCALAPPDATA%\Doubao\Application\app\local_webcontents\biz\biz.pak`（若默认路径不存在，会只读回退查询 Windows 卸载注册表 `Uninstall\Doubao` 定位自定义安装目录），按 Chromium DataPack v5 第 1 条资源的 JSON 清单直接索引 `stable/*/bdms.js`，解压到内存并在隔离的短生命周期 Node 子进程中生成 `a_bogus`。
   - 公共请求参数（`device_id`、`web_id`、`pc_version`、`chromium_version` 等）动态读取自本机豆包桌面端 `User Data`（`Local State`、`Last Version`、`manifest.json`、`sdk_storage/log/saman_frontend_*.log`），绝不硬编码或编造设备号。
   - 若本机未安装或未打开过豆包桌面端，Antumi 仅查询并显示签到状态，不发起签到写请求，并提示「要先在这台电脑上安装并打开一次豆包桌面端才能签到」。
4. **失败熔断与自动停用**：实测未签到状态下若 `landing/checkin` 返回风控错误（如 `710010702`）可能已消耗当日签到资格且不可回滚，且接口或签名变更时次日继续自动重试也会反复消耗资格。因此除登录失效（`auth-expired`）外，签到写请求一旦异常或返回非成功回执，Antumi 会立即按 `user_id + 上海日期` 记录当日熔断（写入 `~/.antumi/doubao-checkin-state.json`，当天不再重试），同时**自动关闭「每天自动签到」开关**，等待版本更新或排查后由用户手动重新开启；若是登录失效，则保留自动签到开关，在「设置 → 账号」点击「重新登录」完成 `doubao login` 后自动恢复。若用户在豆包桌面端手动完成签到，只读查询检测到 `checked_in_today=true` 后会自动解除当日熔断显示。

## 参考与验证

- 在 Windows（豆包 CLI 2.41.1 + 豆包桌面端 2.40.20）实测验证了 PowerShell `.NET ProtectedData::Unprotect` 只读解密 `DCSW1` 登录态、`biz.pak` DataPack v5 清单提取 `stable/1.0.1.20-alpha.08/bdms.js`、`POST /alice/commerce/sale/subscription/quota/summary/` 额度余额查询，以及 `landing/get → landing/report → landing/checkin` 带 `a_bogus` 与 `msToken` 的完整签到链路。
- macOS 与 Linux 的豆包 CLI 凭据存储格式与桌面端资源路径尚未实测，因此当前版本仅在 Windows 上开放余额与签到，其他平台静默降级。

## 跨平台适配参考（macOS / Linux，未实测）

当前实现已将平台相关代码隔离在 `doubao-auth.ts`（凭据位置与解密）和 `doubao-desktop.ts`（桌面端目录与 `biz.pak` 路径），上层余额解析、签到状态机、失败熔断与桌面端 UI 均平台无关。以下为后续在 macOS / Linux 上补齐适配时的参考方向（**尚未在真实环境实测，接入前需实机核验**）：

1. **CLI 登录目录**（已从 `@bytedance/doubao-cli/scripts/runtime.cjs` 核对）：
   - macOS：`~/Library/Application Support/doubao_cli/doubao-cli-pc-login`
   - Linux：`${XDG_DATA_HOME:-~/.local/share}/doubao_cli/doubao-cli-pc-login`
   - `doubao-auth.ts` 中的 `doubaoCliLoginRoot()` 已预留三平台路径。
2. **凭据解密差异（待实测）**：
   - Windows 使用 `DCSW1` + DPAPI 加密 `device` 与 `<user_id>/session`。
   - macOS 通常将主密钥或会话保存在 **macOS Keychain**（或使用本地密钥容器文件配合 Keychain 密钥）；接入时需注意避免在后台轮询时触发系统 Keychain 授权弹窗（符合 Antumi 只读不打扰原则）。
   - Linux 通常使用 **libsecret / Secret Service**（GNOME Keyring / KWallet）或本地密钥派生容器。
   - 解密出明文后，4 字节对齐的 `device` / Cookie 二进制结构大概率与 Windows 一致，可直接复用 `parseDeviceId()` 与 `parseCookieJar()`。
3. **桌面端参数与 `biz.pak` 提取（待实测）**：
   - macOS 豆包桌面端的用户数据通常位于 `~/Library/Application Support/Doubao/`（`Local State`、`Last Version`、`sdk_storage/log/saman_frontend_*.log`），`biz.pak` 位于 `/Applications/Doubao.app/Contents/` 资源目录内；Chromium DataPack v5 格式平台无关，找到路径即可直接复用 `extractBdmsFromPak()`。
   - macOS 需按实机抓包/日志对齐 `os`、`channel`、`User-Agent`、`sec-ch-ua-platform`（`"macOS"`）以及签名器里的 `navigator.platform`（`MacIntel`）。
   - Linux 若无官方豆包桌面端，在补齐 CLI 凭据读取后可先开放额度余额与只读签到状态，签到写操作继续沿用 `device-missing` 安全降级。

