# 插件

插件给 Antumi 增加内容。它可以提供任务来源、自带页面（SDK 0.2.0 起），也可以只带数据：技能、斜杠命令、MCP 服务和宠物，这样的包不运行任何插件代码（带 MCP 脚本的包除外，见下）。插件不提供 Agent 接入。带代码的插件是可信的本机程序：独立 Node 进程隔离崩溃，但不限制文件或网络访问；登录和同步会把对应来源的凭据交给它。因此每个插件在 manifest 里写明自己会访问什么（[访问清单](#访问清单)），安装和更新前 Antumi 把它列给你确认。

[安装与使用](#使用) · [访问清单](#访问清单) · [数据贡献](#数据贡献) · [开发来源插件](#开发一个任务来源插件) · [插件页面](#插件页面) · [上架插件市场](#上架插件市场) · [开发模式](#开发模式) · [Manifest](#manifest) · [通信协议](#协议-v1)

## 使用

### 插件市场

「设置 → 插件」里的「插件市场」列出可以安装的插件，按名称排序，不排名、不标推荐；每一项写明作者（发布它的 GitHub 账号或组织）、带来的内容类型和扫描状态，可按名称、描述或作者搜索。点「刷新市场」会重新读取。

市场背后是 `flyhero/antumi-plugins` 仓库里的一份索引（`market/plugins.json`）。core 只在你打开市场或点「检查更新」时读取它，启动时不读，读到后缓存在本机，一小时内不重复读；读取失败时显示上次保存的列表，没有保存过就显示应用自带的列表，并告诉你是哪一种。

扫描状态有两种：

- **已扫描 vX.Y.Z**：索引里钉住了这个版本的 ZIP 和它的 SHA-256，并对这个版本跑过自动扫描。安装时 core 只下载这个文件，解压前先核对哈希，包里的插件 ID、版本和访问清单与索引不一致就拒绝安装。
- **未经扫描**：没有可钉住的版本。安装时下载最新的正式 Release，由你自行负责，下载前也没有访问清单可看，装好后才会列在已安装的插件里。

「已扫描」不是「安全」。扫描是基于规则的静态检查，不用任何 AI 模型，只看打包后的文件里写得出来的东西，故意规避的人总能做到；它抬高做坏事的门槛，并让访问范围的每次变化被人看到。有问题的版本被发现后，索引会标记它：你装着这个版本时，插件旁显示原因，但 Antumi 不会替你停用或卸载，是否继续用由你决定；索引也不会再把它当作可更新的版本。

当前的八个来源插件（GitHub、Jira、Linear、禅道、飞书项目 / Meegle、TAPD、GitLab、CNB）在各自发布声明了访问清单的版本之前进不了索引，所以先以「未经扫描」列在应用自带的列表里，安装方式和以前相同。索引里有了某个插件的条目后，以索引为准。

### 安装前的确认

不论从市场、本地目录、ZIP 还是 GitHub 项目安装，Antumi 都会先读出包里的 manifest，弹出确认框：插件名称、版本、含不含代码、访问清单，以及它是「已扫描」还是「未经扫描，由你自行负责」。点安装后才会真正装上。同一个插件已经装着、新包要求更多访问时，框里只列新增的几项。

装好的插件在「设置 → 插件」里显示自己的名称和说明、「不含代码」标记、一行访问摘要（点开是完整清单）、它带来的内容，以及没能生效的内容和原因。

### 更新

- 从市场装的插件，新版本只从索引得知：插件发了新 Release，要等它被扫描并写进索引（通常不超过一天）才会提示更新，没列入索引的 Release 不会被提供。市场里的插件一律如此，包括从原来的推荐列表装上、且 ID 和仓库与索引条目一致的。
- 其余的安装记录（本地目录、ZIP、自己的 GitHub 项目、fork）更新方式不变，见下，界面不显示「已扫描」。
- 新版本比已装版本多要求了访问，更新前会再次确认并列出新增的几项，不确认就继续用现在的版本。

## 从其他位置安装

也可以安装本地目录、ZIP 或 GitHub 项目。目录和 ZIP 的根目录必须有 `manifest.json`；目录安装会复制文件，后续修改开发目录不会改变已安装版本（要边改边试，用[开发模式](#开发模式)）。GitHub 填写项目地址（`https://github.com/owner/repository`，或 `owner/repository`），安装最新正式 Release：只有一个 ZIP 时直接安装，有多个时在界面里选择。安装来源仍可带 `tag`、`tagPrefix` 和 `asset`（市场里未经扫描的条目用它们定位各自的发布）；未指定标签时使用最新正式 Release，显式 `tag` 优先于 `tagPrefix`。按 ZIP 名安装的记录（界面安装 GitHub 项目时会记下 ZIP 名）若名字带版本号（`<名字>-1.2.0.zip`），更新时找带同名不同版本 ZIP、版本最高的正式 Release，不要求它是仓库最新的 Release，所以多插件仓库里别的插件发版不会挡住更新；接口限流时从发布页由新到旧最多查 20 个 Release。多个 ZIP 又没指定 `asset` 时拒绝安装。API 分页每页 100 条、最多 10 页；超限要求显式标签，不猜测版本。API 限流时按发布网页分页筛选，最多 10 页。查 Release 先用 GitHub 接口；接口因同一出口 IP 请求过多拒绝（403、429，多人共用的 VPN 常见）时，改从仓库的发布页读标签（`releases/latest` 的跳转）和附件列表（`releases/expanded_assets/<标签>`），下载地址同样只接受该仓库的 `releases/download/`。

安装文件放在 `ANTUMI_HOME/plugins/<id>/<version>/`（默认 `~/.antumi/plugins/`）。`active.json` 原子记录启用状态、当前版本、安装来源和来源 ID 归属。版本目录不覆盖；重新开发需要增加版本号。手动更新使用原安装来源，GitHub 更新按可选标签前缀检查最新正式 Release；不兼容版本拒绝安装。界面可以切换到保留的旧版；切换到要求更多访问的旧版或新版同样会先确认。

安装和更新先检查包、Antumi 版本、协议握手和已有设置。切换前暂停该来源，取消登录与请求、等待正在提交的数据完成，再校验设置和原子替换指针；失败继续使用旧版。首版不支持数据迁移，更新必须兼容已有配置及凭据格式，不允许增删来源 ID。

core 启动时不再为每个插件起一个进程：不读环境变量、且已在这个协议版本下握手过的插件，启动时只读它的记录，需要同步或调用时才启动；只带数据的包从不启动进程。

登录和筛选条件仍在「集成」的对应来源页面设置。停用会移除来源入口、停止同步，并撤下它带来的技能、斜杠命令、MCP 服务和宠物；卸载删除插件程序和这些内容，但保留来源设置、凭据和导入任务。来源 ID 的归属也保留，防止其他插件接管凭据。

## 独立维护的来源插件

八个插件统一在 `flyhero/antumi-plugins` 仓库维护，目录为 `plugins/github`、`plugins/jira`、`plugins/linear`、`plugins/zentao`、`plugins/meegle`、`plugins/tapd`、`plugins/gitlab`、`plugins/cnb`。插件 ID 为 `antumi.<来源>`，来源 ID 为 `github`、`jira`、`linear`、`zentao`、`meegle`、`tapd`、`gitlab`、`cnb`。Antumi 主仓库在 `packages/core/src/plugins-market-snapshot.json` 里放一份市场快照：离线时市场显示它，上面还没有钉住版本的八个插件也列在这里（名称、说明、仓库地址、标签前缀、旧仓库列表）。主仓库不保存或打包这些插件的 ZIP、源码与依赖。

这份快照里的条目没有钉住版本时，安装取该标签前缀（`github-v`、`jira-v`、`linear-v`、`zentao-v`、`meegle-v`、`tapd-v`、`gitlab-v`、`cnb-v`）下版本最高的正式 Release，跳过草稿与预发布，按公开 Release 读取；仓库尚未发布 ZIP 时安装会提示重试，不改变现有数据。

旧版已安装的 GitHub 插件继续从用户插件目录加载；旧 `bundled` 安装记录仍可读取，通过市场条目的 GitHub 仓库检查更新。原四个 `flyhero/antumi-plugin-*` 仓库的安装在用户主动检查更新时迁移到新仓库；只匹配条目明确列出的旧地址，不迁移本地安装或自定义 fork。新包验证成功后才保存来源变更，同版本也会保存新来源，失败保留原记录。不会覆盖已有安装或自动重新启用被停用、卸载的插件。

Jira 的站点、JQL、凭据及已导入任务继续保留。升级不会自动安装 Jira；用户在市场里点 Jira 后，core 接续旧 `jira: builtin` 归属并使用原实例设置，成功安装后归属改为 `antumi.jira`。未安装或下载失败时不改写旧数据。旧 `jira.json` 的配置迁移仍由 core 负责，与插件下载分开。

插件仓库根目录运行 `npm ci && npm run check`，得到各 `plugins/<slug>/dist/plugin/` 和带版本号的 ZIP。普通 CI 只检查和上传构建产物；推送与插件版本匹配的 `<slug>-vX.Y.Z` 标签后，Release 工作流验证并只上传对应插件的 ZIP。预发布不作为默认安装的版本，已有 Release 不覆盖。应用构建只处理自身运行时，不需要访问插件仓库或网络。

连接缺少 `plugin-market` 能力的旧 core 时，客户端仍显示原来的推荐列表和直接安装；缺少 `plugin-access` 时安装和更新不弹访问确认。

## 访问清单

manifest 的可选字段 `access` 写明插件会碰什么。没有它的带代码插件在界面上显示「未提供访问清单」，只带数据的包没有什么可写，显示「不含代码」。它分两部分，区别在 Antumi 管不管得住：

- **Antumi 里的数据（`antumi`）**：插件向 Antumi 要的数据范围，每项可带一句理由 `why`（最多 200 字符）和英文翻译。这一部分将由 Antumi 逐次检查，没列出的范围一律拒绝。目前还没有开放读取这些数据的接口，所以现在声明范围不会让插件多出任何能力，清单先用于展示和确认。
- **本机和外部（`network`、`files`、`processes`、`networkFromSettings`）**：插件自己的说法。带代码的插件是普通 Node 进程，文件和网络访问拦不住，Antumi 不做限制，扫描只核对代码里的主机、子进程和文件模块有没有写进这里。安装界面里这部分单独成段，标题写明「插件自述，Antumi 不做限制」。

```json
"access": {
  "antumi": [
    { "scope": "tasks:read", "why": "读取任务标题，写进通知", "translations": { "en": { "why": "Reads task titles for the notice" } } }
  ],
  "network": ["https://api.example.com"],
  "files": [{ "path": "~/Documents/notes", "mode": "read" }],
  "processes": ["git"],
  "networkFromSettings": true
}
```

四个数组都可以省略，默认为空。

| 字段 | 含义与限制 |
|---|---|
| `antumi` | 范围列表，最多 16 项，同一范围不能重复，范围见下表 |
| `network` | 会访问的站点，写成完整的 https 源（`https://host`，端口不是默认值时带上，不带路径），不支持通配，子域名要单独列；最多 32 项，每项最多 300 字符 |
| `files` | 会读写的路径，`mode` 为 `read` 或 `write`（写包含读）；最多 16 项，路径最多 500 字符 |
| `processes` | 会运行的其他程序的名称；最多 16 项，每项最多 200 字符 |
| `networkFromSettings` | 只能写 `true`：还会访问用户在它的设置里填写的地址。自建的任务来源说不出固定的站点，用这一项如实说明；代码里写死的站点仍要列在 `network` |

core 在远程机器上时，`files` 和 `processes` 指的是那台机器，界面上会说明。

`antumi` 里可用的范围（界面上显示右侧的说法）：

| 范围 | 界面上的说法 |
|---|---|
| `tasks:read` | 读取任务 |
| `tasks:write` | 创建和启动任务 |
| `conversations:read` | 读取会话列表和状态 |
| `conversations:content` | 读取会话内容 |
| `conversations:send` | 向智能体发消息，让它执行操作 |
| `workspace:read` | 读取代码改动和 PR |
| `sources:read` | 读取任务来源的事项 |
| `agents:read` | 读取智能体配置 |
| `usage:read` | 读取用量 |
| `routines:run` | 运行例程 |
| `model:quick` | 使用你的模型额度 |
| `notify` | 发送通知 |

### 什么时候再次询问

更新（或切换到另一个保留的版本）后的清单比正在运行的多了任何一项，就先确认，不确认就继续用现在的版本：新增的范围、站点、路径、程序，或新开的 `networkFromSettings`，两部分都算。这些不算多：理由或翻译变了；一个路径从读写改成只读，或者已经能写的路径又列了只读。

从来没有声明过 `access` 的旧插件，以前不是没有访问，只是没有说，所以它第一次补上清单时，自述的那一部分（站点、路径、程序）不算多，只有新增的 Antumi 数据范围需要确认。这个规则对市场里的八个来源插件同样适用：它们发出带清单的版本时，用户不会因为把原本就在做的事写下来而被打扰。

## 数据贡献

插件可以在 `contributes` 里直接带数据，Antumi 把它们收为自己的记录，归这个插件所有。收下这些内容不运行任何插件代码；一个只有数据贡献、没有 `entry` 的包叫数据包，从不由插件启动进程，也不需要 SDK；其中不带 MCP 脚本（`main`）的才是「不含代码」。每类最多 16 项，一个插件至少要有一项贡献。

一个只带一条技能和一条斜杠命令的数据包：

```json
{
  "id": "acme.review-kit",
  "version": "1.0.0",
  "name": "评审工具包",
  "description": "代码评审用的技能和一条命令。",
  "translations": { "en": { "name": "Review kit", "description": "A skill and a command for code review." } },
  "engines": { "antumi": ">=0.24.0 <1.0.0" },
  "contributes": {
    "skills": [{ "path": "skills/review-checklist" }],
    "chatCommands": [{ "name": "review", "description": "按清单评审改动", "prompt": "按评审清单检查当前改动：$ARGUMENTS" }]
  },
  "access": { "antumi": [], "network": [], "files": [], "processes": [] }
}
```

包里放 `skills/review-checklist/SKILL.md`。对应关系：

| 键 | 写法 | 你会看到什么 |
|---|---|---|
| `skills` | `{ "path": "包内的技能目录" }`。目录里要有 `SKILL.md`，开头的 frontmatter 里 `name` 与目录名一致（小写字母、数字、连字符），`description` 不超过 1024 字符；目录最多 512 个文件，总大小有上限 | 技能库里多一个以 `plugin-` 开头、后接插件 ID（点换成连字符）的条目，来自这个插件。它和仓库来源的技能一样，由你按 Agent 选择启用，新装时一个都不启用；更新、回滚、检查更新和删除只能随插件进行 |
| `chatCommands` | `{ "name", "description", "prompt" }`：名称最多 40 字符，字母数字开头，可含 `_`、`:`、`-`；说明最多 200 字符；提示词最多 20,000 字符，其中的 `$ARGUMENTS` 替换成用户在命令名后输入的内容 | 输入框里多一条斜杠命令，设置里标明来自哪个插件、只读；你可以把它固定到输入框上方，这个选择在插件更新后保留 |
| `mcpServers` | 二选一：`{ "name", "main": "包内的 JS 文件" }` 或 `{ "name", "url": "https://…" }`。名称小写字母、数字、`_`、`-`，最多 32 字符，不能叫 `antumi`；`main` 必须是 `.js`、`.mjs` 或 `.cjs`；`url` 只接受 https，最多 2048 字符 | 「设置 → MCP 工具」里多一个服务，标明来自哪个插件。默认启用并交给支持的 Agent，你可以关掉它或改选 Agent，这些选择在更新后保留；编辑和删除只能随插件进行 |
| `pets` | `{ "path": "包内的宠物目录" }`，目录内容和导入的宠物一样（`manifest.json` 加图片） | 宠物库里多一只，标明来自哪个插件；是否选用由你决定，删除和替换只能随插件进行 |

`main` 脚本不由插件启动，而是由 Agent 像启动你自己添加的 MCP 服务那样启动，用的是运行插件后台的同一个 Node（每次启动时查找，应用或插件更新后不会留下失效路径）；它拿不到环境变量，远程服务也不带请求头。所以带 `main` 的包在界面上显示「含代码」，市场索引的 `code` 也为 true：脚本会在 Agent 用到这个服务时运行，安装前要像对待带代码的插件一样看它。只含数据和远程服务地址的包才是「不含代码」。

名字冲突时用户的优先：斜杠命令或 MCP 服务的名字已经被你、或先装的另一个插件占了，这一项不生效，并在插件的「设置 → 插件」条目里写明原因，不会覆盖已有的；宠物同理，一只宠物的 ID 已有、或与内置宠物同名同样跳过。斜杠命令总数已满（200 条）也会跳过。停用插件，它的全部内容一起消失，重新启用时恢复，卸载时一起删除。同一版本重复应用不写任何东西。

包的限制与其他插件相同（见 [Manifest](#manifest)）。包里的路径不能越出包、不能是符号链接。

## 开发一个任务来源插件

插件在自己的仓库开发、测试和发布，通过安装包接入 Antumi。插件市场是可选的分发入口；第三方插件可以直接用本地目录、ZIP 或 GitHub 仓库地址安装。

这一节讲任务来源接口，适用于任务、Bug、需求、Issue 等事项。`type` 表示事项类型，一个来源可以返回多种类型。自带页面见[插件页面](#插件页面)；右侧边栏和 Agent 接入目前没有可用的 SDK 接口。

### 1. 从模板跑通第一个插件

准备 Node 24、npm，以及 Antumi 主仓库约定的 pnpm 12。下面的命令在 macOS/Linux 终端执行，Windows 可以复制相同目录和文件后运行对应的 npm 命令。

SDK 尚未发布到 npm 时，可从主仓库生成一个独立的 SDK 包。它包含运行时代码和类型声明，插件仓库之后只需保留这个包，无需依赖本地 Antumi 源码：

```sh
git clone https://github.com/flyhero/antumi.git
cd antumi
pnpm install --frozen-lockfile
mkdir -p work
pnpm --dir packages/plugin-sdk pack --out ../../work/antumi-plugin-sdk-0.9.0.tgz
cd ..

cp -R antumi/templates/source-plugin antumi-plugin-acme
cp antumi/LICENSE antumi-plugin-acme/LICENSE
mkdir -p antumi-plugin-acme/vendor
cp antumi/work/antumi-plugin-sdk-0.9.0.tgz antumi-plugin-acme/vendor/
cd antumi-plugin-acme
npm install ./vendor/antumi-plugin-sdk-0.9.0.tgz
npm run check
```

SDK 已发布到 npm 后，也可以安装你验证过的 `@antumi/plugin-sdk` 版本。首次安装生成的 `package-lock.json` 一起提交，之后独立仓库和 CI 使用 `npm ci`。使用本地 SDK 包时，`vendor/*.tgz` 也需要提交；`node_modules/`、`dist/`、Token 和 `.env` 文件不提交。

模板无需真实平台账号，先返回一条 `EX-1` 演示事项。执行检查后，在 Antumi 的「设置 → 插件 → 从其他位置安装」选择 `dist/plugin/` 或生成的 ZIP，即可验证安装、登录、收件箱和详情拉取。

### 2. 设置自己的标识与配置字段

接入真实平台前，修改下面这些位置：

| 文件 | 修改内容 |
|---|---|
| `package.json` | 包名，例如 `antumi-plugin-acme`，以及插件版本 |
| `manifest.json` | 插件 ID，例如 `acme.tracker`；来源 ID，例如 `acme-tracker`；插件的 `name` 和 `description`、来源的显示名称、设置字段、环境变量白名单、如实的 `access` 和已验证的 Antumi 版本范围 |
| `src/source.ts` | `source.id` 与 manifest 中的来源 ID 保持一致，实现平台 API 调用 |
| `src/source.test.ts` | 替换演示数据，验证你自己的登录、筛选、分页、状态映射与详情 |

插件 ID 使用自己的命名空间；来源 ID 以小写字母开头，只含小写字母、数字和连字符，最多 32 字符。发布后这些 ID 会关联用户的配置、凭据及已导入任务，应保持稳定。`package.json` 与 manifest 中的版本必须相同。

设置字段只在 manifest 声明，由 Antumi 渲染。自建平台可以声明一个地址字段：

```json
{
  "key": "apiBase",
  "type": "url",
  "label": "API 地址",
  "required": true,
  "bindsCredential": true,
  "placeholder": "https://tracker.example.com/api",
  "translations": { "en": { "label": "API URL" } }
}
```

`normalizeSettings` 负责校验和规范化地址，包括平台是否支持自定义域名、端口或部署子目录。`bindsCredential: true` 会在地址变更时退出登录；Token 等密钥通过登录问答获取，不做成设置字段。需要环境变量时，同时写进 manifest 的 `env` 白名单和 `envCredential` 实现。

`engines.antumi` 按实际验证的宿主版本填写，不要直接沿用模板范围。协议都是 v1，也可能只有较新的宿主支持图片等可选能力。

### 3. 实现来源接口

入口沿用模板的 `src/main.ts`：

```ts
import { runSourcePlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { source } from './source.js'

runSourcePlugin({ manifest, sources: [source] })
```

业务对象实现 SDK 的 `SourcePlugin`。设置、凭据存储、登录界面、同步和导入由 Antumi 管理；插件负责与目标平台通信：

| 方法 | 要做的事 |
|---|---|
| `normalizeSettings(values)` | 校验地址、应用默认筛选，返回字符串字典 |
| `login(session, settings, signal)` | 用 `await session.prompt(...)` 获取 Token 等凭据，调用平台验证后返回 `{ credential, account }` |
| `list(settings, credential, signal)` | 分页读取和筛选平台事项，返回最多 200 条 `SourceIssue` |
| `fetch(settings, credential, key, signal, options)` | 读取完整正文、评论，返回事项字段和 Markdown 原文快照；`options.images === false` 时可先不下载图片，用 `imagesDeferred` 写明留下的张数（SDK 0.1.2） |
| `normalizeKey(key)`，可选 | 规范化事项编号，例如去掉空格或统一大小写 |
| `envCredential(env)`，可选 | 从获准传入的环境变量读取凭据，未配置时返回 `null` |

`SourceIssue` 的最小例子：

```ts
import type { SourceIssue } from '@antumi/plugin-sdk'

const issue: SourceIssue = {
  key: 'ACME-123',
  title: '修复登录失败',
  url: 'https://tracker.example.com/issues/123',
  status: '处理中',
  statusCategory: 'doing',
  type: 'Bug',
  priority: 'P1',
  updatedAt: null
}
```

`key` 最多 160 字符，只含字母、数字和 `._/#-`，首字符必须是字母或数字；将平台编号转换为稳定、唯一的值。`statusCategory` 映射到 `todo`、`doing`、`done` 或 `unknown`。`updatedAt` 是毫秒时间戳，缺失时返回 `null`；没有优先级时 `priority` 也返回 `null`。

`fetch` 在同样的事项字段上增加 `markdown`，最多 50,000 字符；图片的返回格式见下方「来源图片」。平台无效凭据、查询错误、事项不存在等情况使用 SDK 的 `SourceError`，不要把 Token 或完整响应正文带进错误和日志。

所有网络请求传递收到的 `signal`；登录问题逐个 `await`。每次操作会启动一个新进程，不依赖跨操作的内存状态。stdout 留给 SDK 协议，日志写 stderr。插件只导入公开的 `@antumi/plugin-sdk`，不导入 core、Electron 或私有 workspace 包。完整接口和限制见 [SDK 文档](../packages/plugin-sdk/README.md)。

### 4. 测试、构建与本地安装

```sh
npm run check
```

检查包括类型、单元测试和打包。测试使用模拟平台响应，覆盖登录失败、分页和筛选、事项编号、状态映射、取消请求以及正文转换；有自建站点时验证地址和子目录保留。发布前再用目标平台的真实账号验证权限与 API 版本。

模板生成的目录形态如下，文件名随包名和版本变化：

```text
dist/
  plugin/
    manifest.json
    main.mjs
  antumi-plugin-acme-0.1.0.zip
```

ZIP 根目录直接放 `manifest.json` 与入口，SDK 和运行时依赖已打进 `main.mjs`。用户不需要安装 Node 或执行 npm。选择本地目录安装时选 `dist/plugin/`，不要选含 ZIP 的整个 `dist/`。

需要额外检查安装包时，可回到 Antumi 主仓库执行：

```sh
pnpm exec tsx scripts/verify-source-plugin.ts ../antumi-plugin-acme/dist/antumi-plugin-acme-0.1.0.zip
```

它检查解压、宿主版本兼容及真实插件进程加载，不登录平台、不读用户数据。应用内联调使用独立测试目录：`ANTUMI_HOME=~/.antumi-demo pnpm dev`。目录安装会复制产物，修改源码后要重新构建并增加版本号，再安装新版本。

### 5. 发布到自己的 GitHub 仓库

将插件源码、锁文件及必要的 SDK 包推送到独立仓库。在 GitHub 创建正式 Release，把构建得到的插件 ZIP 作为附件上传；自动生成的源码 ZIP 不是插件安装包。模板 CI 只验证并上传构建产物，不自动创建 Release；需要自动发版时可参考 [antumi-plugins 的 Release 工作流](https://github.com/flyhero/antumi-plugins/blob/main/.github/workflows/release.yml)，用插件标签前缀分别发布。

用户在「设置 → 插件 → 从其他位置安装」选择 `GitHub Release`，填写 `owner/repository` 并确认信任即可安装。默认读取最新正式 Release；测试版需要填写 Release 标签，多个 ZIP 则填写目标 ZIP 的附件名。后续「检查并更新」仍从同一仓库下载。

每次更新同步增加 package 和 manifest 的版本，保持来源 ID、凭据格式和已有设置兼容。安装包不覆盖同一版本，Antumi 会保留旧版供切换。

### 6. 上架插件市场

发布带插件 ZIP 的正式 Release 后，可以把它提交到[插件市场](#上架插件市场)。提交的是插件仓库里的一条索引记录，不是向 Antumi 主仓库提 PR；插件仍由你的仓库独立发布。manifest 里写好 `name`、`description` 和如实的 `access`，是上架的前提。

### 可以参考的完整实现

- [GitHub](https://github.com/flyhero/antumi-plugins/tree/main/plugins/github)：Token 登录、搜索筛选、Issues 与 Pull Requests。
- [Jira](https://github.com/flyhero/antumi-plugins/tree/main/plugins/jira)：JQL、富文本、评论与图片附件。
- [Linear](https://github.com/flyhero/antumi-plugins/tree/main/plugins/linear)：团队和项目筛选、GraphQL 分页。
- [禅道](https://github.com/flyhero/antumi-plugins/tree/main/plugins/zentao)：自定义站点、任务/Bug/需求及 RESTful API v1。
- [飞书项目 / Meegle](https://github.com/flyhero/antumi-plugins/tree/main/plugins/meegle)：官方 MCP 服务、个人 MCP Token、MQL 条件筛选。
- [TAPD](https://github.com/flyhero/antumi-plugins/tree/main/plugins/tapd)：个人访问令牌、需求/缺陷/任务、按处理人和状态筛选、评论同步。
- [GitLab](https://github.com/flyhero/antumi-plugins/tree/main/plugins/gitlab)：gitlab.com 与自建实例（`baseUrl`）、个人访问令牌、Issues；存的 token 也用来开 merge request（见 ARCHITECTURE.md 的 Pull Request）。
- [CNB](https://github.com/flyhero/antumi-plugins/tree/main/plugins/cnb)：cnb.cool 与自建站点（`baseUrl`、`apiBaseUrl`）、访问令牌、Issues，可关闭、重开和发评论。

## 插件页面

插件可以自带页面：安装并启用后，侧栏多一个入口，点开后页面占满主区域。页面的界面由插件自己画，Antumi 只负责显示它、把它的调用转给插件的后台。一个插件可以只有页面、没有任务来源。需要 core 声明 `plugin-pages`；连到不支持的旧 core 时侧栏不显示入口。

```
页面（隔离 iframe，插件自己的 HTML/JS/CSS）
   │ postMessage，每条消息带令牌
desktop 渲染进程（PluginPageView）
   │ RPC plugins.pageCall
core（PluginService）──启动──> 插件的 Node 进程
```

### 声明和后台

```json
{
  "contributes": {
    "pages": [{ "id": "reader", "label": "阅读", "translations": { "en": { "label": "Reader" } }, "entry": "page/index.html" }]
  }
}
```

`id` 以小写字母开头，只含小写字母、数字和连字符，最多 32 字符；一个插件最多 4 个页面。`label` 是侧栏入口的名字。`entry` 是页面的 HTML，必须放在包里的子目录中：这个目录下的所有文件都会交给页面，所以不能是包的根目录。包里除 JS、JSON、Markdown 外，还可以有 `.html`、`.css` 和图片（`.svg .png .jpg .jpeg .webp .gif`），不接受字体。

页面可选 `icon: { "path": "M6 4v12h9" }`，声明侧栏入口图标：在 `0 0 20 20` 坐标中画一条 SVG 路径，使用宿主文字颜色、1.6px 描边和圆角端点；路径最多 1024 字符，仅接受路径指令与数字，不接受 SVG 标记或图片地址。未声明或连接旧 core 时沿用通用插件图标。

后台用 SDK 的 `runPlugin` 注册页面可以调用的方法，页面 id 必须和 manifest 完全一致：

```ts
import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }

runPlugin({
  manifest,
  pages: {
    reader: {
      async list(params, { signal }) { /* 请求外部服务，返回 JSON */ }
    }
  }
})
```

每次调用启动一个新进程，握手后执行一个方法，后台不保留内存；要缓存就放在页面里。方法抛出的错误，消息会原样交给页面，不要带凭据。`runSourcePlugin` 保留原有签名，旧插件不用改。

### 页面

页面用 SDK 的浏览器端入口和 Antumi 通信：

```ts
import { connect } from '@antumi/plugin-sdk/page'

const host = await connect()
const topics = await host.call('list', { channel: 'hot' })
```

| | 作用 |
|---|---|
| `call(method, params)` | 调用自己插件的后台，60 秒超时，失败时带着后台给的消息 |
| `theme`、`onTheme` | 应用当前的配色和字体，以 CSS 变量给出（`--bg`、`--surface`、`--text`、`--accent`、`--font`、`--chat-font-size` 等）；SDK 已经把它们设到页面的根元素上，样式里直接用 |
| `locale` | 界面语言，`zh-CN` 或 `en` |
| `state`、`setState` | 页面想留到下次的少量数据（JSON） |
| `open(url)` | 在内置浏览器打开 http/https 链接 |
| `leave()` | 回到会话 |

页面在隔离的 iframe 里（`sandbox="allow-scripts"`，没有自己的源），受这条 CSP 约束：

```
default-src 'none'; script-src antumi-plugin:; style-src antumi-plugin: 'unsafe-inline';
img-src antumi-plugin: https: data: blob:; media-src antumi-plugin: https:;
connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'
```

写页面时要注意：

- 脚本只能是外链的普通脚本（打包成 IIFE）。ES module 和内联脚本都不会执行。
- 页面不能联网，数据都经后台取。图片可以直接用 https 地址。
- 没有 `localStorage`、cookie 和 IndexedDB，要留的数据用 `setState`。
- 页面不能跳转，链接用 `open()`。
- 焦点在页面里时，带 ⌘/Ctrl/Alt 的组合键和 F1–F12 由 SDK 转给应用，应用快捷键照常可用。

### 离开和回来（SDK 0.4.0）

离开插件页面时，Antumi 不卸载它，只是藏起来，页面里的脚本照常运行；10 分钟内回来，页面原样还在，不重新加载。超过 10 分钟，或者同时藏着的页面超过 3 个时，最久没看的那个会被卸载，下次打开重新加载，靠 `state` 恢复。

页面藏着的时候：

- SDK 把 `document.visibilityState` 报成 `hidden`，`document.hidden` 为真，并触发 `visibilitychange`；回来时报回 `visible`。轮询、定时刷新这类后台工作应当监听这个事件停下来，和普通网页在后台标签里一样。窗口本身被最小化时照样报 `hidden`。
- 新发出的 `call` 先由应用暂缓，页面重新显示时再转给后台；已经在进行的调用照常完成。暂缓超过 50 秒的调用不再发出，直接以错误结束，免得在页面已经超时放弃之后才执行写入。
- `open`、`leave` 和转给应用的快捷键都被忽略：用户这时在看别的页面。`setState` 照常保存。

旧版 SDK 打包的页面收不到可见性消息，`visibilityState` 一直是 `visible`，但调用暂缓和上面的忽略规则同样适用。

### 站点登录（SDK 0.3.0）

插件在 manifest 声明 `browserSites: [{ id: 'forum', origin: 'https://forum.example', loginPath: '/login' }]` 后，页面后台可调用 `context.browser`：`open` 打开官网登录页，`status` 检查会话 Cookie 是否存在，`request` 使用该会话请求站点，`disconnect` 关闭该会话的标签、取消请求并清理浏览器数据。站点确实使用独立的 HTTPS 请求源时，在同一项中用 `requestOrigins` 明确列出；它们只供请求使用，不改变登录页和会话归属。新 core 声明 `plugin-browser-sessions`，插件进程握手声明 `browser-sessions`；旧 core 会得到 SDK 的升级提示。

`request` 参数为 `{ action: 'request', site: 'forum', path: '/posts', method: 'POST', headers: { 'x-csrf-token': '...' }, body: '...' }`，返回 `{ connected, response: { status, headers, body } }`。默认请求登录源；使用声明的附属源时另传 `origin`。只允许声明的 HTTPS 源及相对路径、GET/POST 和受限请求头，不跟随重定向，不返回 Set-Cookie。正文最多 4 MiB；要发二进制（比如上传图片时自己组好的 multipart 表单），把字节用 base64 编码放进 `body`，并传 `bodyEncoding: 'base64'`，宿主解码后再发出（SDK 0.4.0，core 握手声明 `browser-binary`；旧 core 上 SDK 直接报错，不会把编码后的文字当正文发出去）。每次请求默认 12 秒；长轮询可用 `timeoutMs` 调整到最多 40 秒。响应最多 4 MiB，仍受页面一次调用 60 秒的限制。宿主不会自动重试写入。

Cookie 由 desktop main 的 Chromium 会话保管，按 Antumi 数据目录、插件与站点隔离；core 校验声明和请求权限，保持无 Electron 依赖。普通浏览器标签和其他插件不会共享账号。`connected` 仅说明 Cookie 存在，插件须读取站点自己的当前用户接口来确认是否登录。页面状态、错误、日志中都不能存放凭据。打开登录页时只向发起调用的客户端通知显示标签；这个能力不开放给手机 RPC。应用关闭时不可用。

本地验证运行 `pnpm test:plugin-sessions`（需要 Electron 和 OpenSSL）：独立临时目录、本地 HTTPS 站点，检查真实 Chromium 的 Cookie、隔离、POST、重定向和退出清理，不访问真实社区。

### 大小与并发

| | 上限 |
|---|---|
| 页面文件 | 合计 8 MiB，256 个 |
| 一次调用 | 60 秒，输出 8 MiB，参数 3 MiB（旧版 64 KiB） |
| 同时进行的调用 | 每个插件 4 个 |
| `setState` | 32 KiB |

页面文件由渲染进程从 core 取回（core 可能在另一台机器上），交给 Electron main 放在内存里，用 `antumi-plugin:` scheme 提供给 iframe；页面被卸载、窗口关闭或刷新时清掉。手机端不显示插件页面。

带页面的插件装上后不要把 Antumi 降级到不支持页面的版本：旧版 core 读不了只有页面的插件记录，会启动失败。降级前先卸载这类插件。旧版 Antumi 安装带页面的插件会报清单格式错误。

## 上架插件市场

任何人都可以把插件提交到市场，插件的代码和 Release 仍在自己的仓库，市场只收一条指向某个已发布版本的记录。完整的提交步骤、条目字段、扫描规则和维护者怎么审，写在插件仓库的 [`market/README.md`](https://github.com/flyhero/antumi-plugins/blob/main/market/README.md)，这里只说大意：

1. 在自己的仓库发布正式 Release，附上插件 ZIP；`manifest.json` 里用 `access` 如实写明访问清单，并带 `name`、`description`。
2. 本地用 `node market/scan.mjs 你的插件.zip` 扫一遍（在 `antumi-plugins` 仓库里），退出码 0 为干净。
3. 向 `antumi-plugins` 提 PR，在 `market/plugins.json` 里加一条：插件 ID、仓库、标签、ZIP 名、ZIP 的 SHA-256，以及 manifest 里的访问清单和贡献类型。PR 上的工作流下载这个 ZIP，核对哈希并扫描，把报告写进任务摘要。
4. 首次上架由维护者看过合并：看扫描报告有没有拦截项，访问清单的每一项是不是功能确实需要，插件 ID 和名称有没有冒用别人的；以 `antumi.` 开头的 ID 只属于 Antumi 自己的仓库。之后你发布的新版本由定时工作流发现并扫描：没有拦截项、没有新增的待审发现、访问清单没有增加就自动写进索引，否则开 PR 交给维护者。

扫描检查什么：包结构（路径不越界、没有符号链接、原生二进制和可执行文件，声明的入口和贡献的文件都在包里，不带 `entry` 的包里没有 JS）；代码能否读懂（不接受压缩或混淆过的入口文件）；动态代码（`eval`、`new Function`、`vm`、WebAssembly 等）；网络（代码里出现的站点要写进 `access.network`）；子进程和文件模块（要写进 `access.processes`、`access.files`）；环境变量（要写进 `env`）；以及和上一个版本对比，新增的访问单独列出。检查对入口文件做语法分析后按规则匹配，不运行插件，也不用任何 AI 模型。

它的局限也要说清：只看打包后的单个文件里写得出来的东西，拆开拼接的字符串、运行时下载再执行的代码之类可以绕过；页面 HTML、技能和提示词的文字内容不在检查范围。所以界面只写「已扫描」，从不写「安全」。

市场之外的插件（本地目录、ZIP、GitHub 项目）不扫描，安装方式不变，界面上不显示「已扫描」。

## 开发模式

写插件时每试一次改动都要重新构建、加版本号再安装很慢。开发模式让 Antumi 直接从你的插件目录运行它，不复制文件。

- **打开**：「设置 → 插件」里的「开发者模式」开关，默认关。这是 core 的设置，目录在 core 所在的机器上：core 关着时，不论客户端怎么显示都拒绝加载。
- **加载**：开关打开后点「加载开发中的插件」，选一个目录（构建输出的 `dist/plugin/`，或数据包的源码目录）。Antumi 读出 manifest，弹出和安装时一样的确认框（访问清单、含不含代码，并写明不经扫描），确认后插件立即启用，在列表里标「开发中」。
- **重新加载**：目录里的文件变化后，等变化停下约 250 毫秒，重新读 manifest、重新准备插件，检查和安装时相同；不需要改版本号。技能和宠物每次重新加载都会重新取一遍。重新加载失败时插件仍留在列表里并显示错误，停止服务，下一次改动会再试。文件系统不发变化通知时（网络共享、容器挂载），点插件旁的「重新加载」。
- **移除**：「移除」只撤掉登记，目录里的文件不动。

它的限制：同时最多加载 8 个；插件 ID 不能和已安装的插件相同，要先卸载再加载，反过来也一样，且目录里的 ID 变了需要移除后重新加载；没有保留的旧版本，不检查更新，从不显示「已扫描」；重新加载不会再询问访问清单，因为 manifest 是你自己的；关掉开关后不再监视目录的改动，也不能重新加载。

## Manifest

```json
{
  "id": "example.tracker",
  "version": "1.0.0",
  "name": "Example Tracker",
  "description": "同步示例平台的任务。",
  "translations": { "en": { "name": "Example Tracker", "description": "Sync tasks from the example platform." } },
  "engines": { "antumi": ">=0.24.0 <1.0.0" },
  "contributes": {
    "sources": [{ "id": "tracker", "name": "Tracker", "settings": [] }]
  },
  "entry": { "runtime": "node", "main": "main.mjs" },
  "access": { "antumi": [], "network": ["https://tracker.example.com"], "files": [], "processes": [] },
  "env": ["TRACKER_TOKEN"]
}
```

`manifest.json` 不超过 128 KiB。字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 点分命名空间，小写字母开头，只含小写字母、数字、连字符，至少两段，最多 120 字符 |
| `version` | 是 | 语义化版本，最多 80 字符；与插件项目的 `package.json` 保持一致 |
| `name` | 否 | 市场和设置里显示的名称，最多 64 字符；没有时显示 ID |
| `description` | 否 | 说明，最多 500 字符 |
| `translations` | 否 | `{ "en": { "name", "description" } }`，英文界面用 |
| `engines.antumi` | 是 | 已验证的 Antumi 版本范围（semver 范围，含预发布）；不满足时拒绝安装 |
| `contributes` | 是 | 见下表，至少要有一项贡献 |
| `entry` | 有来源或页面时必填 | `{ "runtime": "node", "main": "包内 JS 文件" }`，入口必须是 `.js`、`.mjs` 或 `.cjs`；只带数据的包省略它 |
| `access` | 否 | [访问清单](#访问清单) |
| `browserSites` | 否 | 页面后台可用的站点登录，最多 8 项，见[站点登录](#站点登录sdk-030) |
| `env` | 否 | 环境变量白名单，最多 32 项 |

`contributes` 的键：

| 键 | 上限 | 说明 |
|---|---|---|
| `sources` | 16 | 任务来源，来源 ID 服从 `SOURCE_ID_PATTERN`，`settings` 使用现有 `SettingField` schema；见[开发一个任务来源插件](#开发一个任务来源插件) |
| `pages` | 4 | 自绘页面，见[插件页面](#插件页面) |
| `skills`、`chatCommands`、`mcpServers`、`pets` | 各 16 | 数据贡献，见[数据贡献](#数据贡献)；同一类里的路径或名称不能重复 |

有来源或页面的包必须有 `entry`，入口里的代码依赖预先打包。包的限制：整个包最大 32 MiB，最多 2048 个文件及目录；安装时不执行脚本、不安装依赖；不接受符号链接、原生二进制或越界路径；只接受这些文件类型：`.js .mjs .cjs .json .md .txt .map .html .css .svg .png .jpg .jpeg .webp .gif .py .sh .ts .yaml .yml .toml .csv .xml`，以及名为 `LICENSE` 或 `NOTICE` 的文件。

core 使用 `process.execPath` 和 argv 启动入口，不经过 shell。环境只包含 manifest 白名单、`PATH` 和宿主固定的 `ELECTRON_RUN_AS_NODE=1`；禁止声明 `NODE_*`、`ELECTRON_*`、动态链接器变量及 `ANTUMI_HOME`。环境凭据在启用时读取并缓存；修改运行环境后重启 core 或重新启用插件。

## 协议 v1

唯一协议定义在 `packages/protocol/src/plugin.ts`，使用独立的 `PLUGIN_PROTOCOL_VERSION`。独立插件推荐使用 [`@antumi/plugin-sdk`](../packages/plugin-sdk/README.md)；SDK 从这份协议构建，不另维护协议副本。下面是消息约定；参数和结果以 zod schema 为准。

每个操作启动一个进程，先握手，再调用一个方法。一次登录包括全部问答，共用同一进程。stdout 只允许 NDJSON 协议消息；stderr 是日志通道，宿主限制其大小且不展示可能含凭据的原始内容。

```json
{"type":"call","id":"hello","method":"handshake","params":{"protocolVersion":1}}
{"type":"result","id":"hello","result":{"protocolVersion":1,"id":"example.tracker","version":"1.0.0","sources":["tracker"]}}
{"type":"call","id":"call","method":"normalizeSettings","params":{"source":"tracker","settings":{}}}
{"type":"result","id":"call","result":{}}
```

方法为 `handshake`、`normalizeSettings`、`normalizeKey`、`envCredential`、`login`、`list`、`fetch`，以及可选的 `comments`、`image`、`transitions`、`transition`、`comment`。`fetch` 返回文本快照和可选图片（见下文）。`envCredential` 读取进程自己的环境，返回凭据或 `null`，不得索取完整宿主环境。

仅 `login` 期间允许反向消息：

```json
{"type":"prompt","id":"token","prompt":{"kind":"secret","label":"API token"}}
{"type":"answer","id":"token","value":"用户输入"}
{"type":"notify","notice":{"message":"正在验证账号"}}
{"type":"result","id":"call","result":{"credential":{"kind":"token","payload":{"token":"用户输入"}},"account":"账号名称"}}
```

每次只能有一个待回答问题，prompt ID 不重复。失败返回 `{"type":"error","id":"call","error":{"code":"auth-failed","message":"登录失败"}}`，错误码来自现有 `SourceFailure`。

握手 5 秒超时；普通调用最多 120 秒，来源同步 20 秒、规范化 20 秒、环境凭据 10 秒；登录整体最多 15 分钟，单个问题沿用现有 5 分钟等待。除 `fetch` 为 72 MiB 外，输出上限 8 MiB；非法消息、进程退出、取消和超时均结束调用。宿主终止不响应的进程，旧 generation 的结果不得写入来源或任务数据。

## 来源图片

SDK 的 `fetch` 可以返回 `images: [{ name, bytes: Uint8Array }]`。SDK 转成 base64，宿主校验后解码，再交给既有附件仓库存储与检查。限制与 Jira 导入一致：20 张、单张 10 MiB、合计 50 MiB；`fetch` 的进程输出最多 72 MiB，其余操作仍为 8 MiB。按块收集输出后逐行解码，避免对大图片反复复制缓冲。

这是 v1 的可选扩展，旧插件继续工作；图片插件必须使用包含此扩展的宿主。早期 v1 宿主会忽略图片字段，不能以协议版本相同作为图片兼容依据。独立 Jira 插件还要求宿主已移除内置 Jira，否则来源所有权冲突会拒绝安装。

### 评论同步

SDK 0.1.3 支持来源声明 `commentSync: 1`，通过 `fetch.commentState` 建立基线、`comments` 分页补拉新增评论。旧插件不受影响。SDK 0.1.4 起评论可用 `images` 列出其中的图片编号，再实现 `image` 按编号返回图片内容，Antumi 把评论交给 Agent 时才来取。详见 SDK README 和 [来源评论同步](SOURCE-COMMENTS.md)。

### 回写

SDK 0.5.0 支持来源声明 `writeback: 1`，实现 `transitions`、`transition`、`comment`，把状态和评论写回事项；平台不能发评论时再声明 `writebackComment: false`。SDK 0.6.0 起可再声明 `writebackRules`，让设置页按平台给出每个阶段可选的状态。SDK 0.7.0 起 `transitions` 的返回值可带归属事实（当前账号、处理人、类型、所在项目），来源可声明 `writebackTypes`，Antumi 据此只回写归用户的事项、按事项类型套用规则（[来源事项自动化闭环](SOURCE-AUTOMATION.md)）。SDK 0.8.0 起评论可带 `authorId`（作者在平台上的稳定 ID，和 `viewer`、`assignees` 同一种）和 `bot`（机器人或应用写的），事项自动化在事项上提问后，只有报告人、被 @ 的人或用户允许的人的回复才让 Agent 接着做；来源再声明 `commentMentions: 1` 时，`comment` 会收到可选的 `mentions: [{ id, name }]`，由插件写成平台的提及（[在事项上提问](SOURCE-AUTO-INVESTIGATION.md)）。旧宿主忽略这些字段。详见 SDK README 和 [来源回写](SOURCE-WRITEBACK.md)。

