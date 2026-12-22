import type { AgentDescriptor } from './agent-descriptor'

const install = 'npm install -g @bytedance/doubao-cli'

// Doubao CLI (`doubao acp serve`). Its permission setting (_permissions) is Always ask, Ask when
// risky or Allow all; its Plan mode is left out, as approving a plan there takes a reply of its own.
export const doubao: AgentDescriptor = {
  label: '豆包',
  cli: 'doubao',
  setup: 'account',
  modes: {
    ask: { label: '始终询问', description: '运行工具前先询问' },
    auto: { label: '有风险时询问', description: '命令和文件修改由豆包判断有风险时才询问，其他工具运行前询问' },
    bypass: { label: '全部放行', description: '运行工具时跳过审批' }
  },
  startModes: ['ask', 'auto'],
  defaultStartMode: 'ask',
  discussionMode: 'ask',
  readOnlyMode: 'ask',
  capabilities: { readOnly: false, unattended: false, bypass: true, autoMode: true, pathMentions: false, optionsWhileBusy: false, skills: false, userMcp: false, modelProviders: [], accounts: false },
  environment: {
    role: '通过 doubao acp serve 运行本机的豆包 CLI。',
    install,
    verifyNativeModels: true,
    signIn: '在终端运行 doubao login'
  },
  usageWhere: '在 设置 → 账号 或底栏查看',
  proxyPolicy: 'noProxy',
  accountCheckin: {
    sites: [],
    enable: {
      label: '启用豆包签到',
      hint: '开启后 Antumi 才会只读读取本机豆包 CLI 的登录态，通过豆包的私有接口查询和领取每日签到（仅 Windows）。默认关闭。'
    },
    hint: '签到复用本机豆包桌面端的设备参数与签名组件（没装只能看状态）。除登录失效外，签到一旦失败一次会自动关闭每天自动签到并暂停今日重试，避免后续重复触发风控。豆包没有把签到开放给其他程序，用程序代签可能违反它的条款；这个开关由你自己决定，默认关闭。',
    deviceMissing: '要先在这台电脑上安装并打开一次豆包桌面端才能签到',
    signInUnsupported: '当前系统暂不支持读取豆包 CLI 登录态进行签到（目前仅支持 Windows）'
  },
  translations: {
    en: {
      label: 'Doubao',
      modes: {
        ask: { label: 'Always ask', description: 'Ask before running a tool' },
        auto: { label: 'Ask when risky', description: 'Commands and file edits ask only when Doubao finds them risky; other tools ask first' },
        bypass: { label: 'Allow all', description: 'Run tools without asking for approval' }
      },
      environment: { role: 'Runs the local Doubao CLI through doubao acp serve.', install, verifyNativeModels: true, signIn: 'Run doubao login in a terminal' },
      usageWhere: 'Check in Settings → Accounts or the status bar',
      accountCheckin: {
        sites: [],
        enable: {
          label: 'Enable Doubao check-in',
          hint: 'Only once this is on does Antumi read the local Doubao CLI sign-in to show and claim the daily check-in through a private Doubao interface (Windows only). Off by default.'
        },
        hint: 'Checking in uses the local Doubao desktop app’s device parameters and signing component (without it you can only see the status). For any failure other than an expired sign-in, daily auto check-in is turned off automatically and retries pause for today to avoid risk control. Doubao does not offer check-in to other programs, and checking in with one may break its terms; this switch is yours to decide, and is off by default.',
        deviceMissing: 'install the Doubao desktop app on this computer and open it once to check in',
        signInUnsupported: 'Doubao daily check-in is currently supported on Windows only'
      }
    }
  }
}
