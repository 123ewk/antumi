import { SQUAD_TOOL_NAMES, type Squad, type SquadMember, type SquadWork, type Task } from '@antumi/protocol'
import path from 'node:path'
import type { PlanBrief } from './agent-prompt'
import { within } from './delegation-scope'

const rosterLines = (squad: Squad) => squad.members.map((member) => `${member.id} · ${member.name} · ${member.agent} · ${member.id === squad.leaderId ? '队长' : member.capability} · ${member.role}`)

export function squadRoster(squad: Squad): string {
  return ['团队成员：', ...rosterLines(squad), squad.instructions ? `团队指令：\n${squad.instructions}` : ''].filter(Boolean).join('\n')
}

// The leader plans with the user before it leads: the plan it settles on is what it then hands out,
// so it already says who does what.
export function squadPlanBrief(squad: Squad): PlanBrief {
  return {
    opening: [
      `这个任务会交给团队「${squad.name}」执行，你是队长。现在先和我一起规划，这次只读代码、讨论和规划，不要修改任何文件。`,
      squadRoster(squad)
    ].join('\n'),
    settle: '3. 我们达成一致后，给出完整的实现计划：目标、实现方案、涉及的文件、验收标准，以及分工：每项工作交给哪位成员、先后顺序（只读分析可以并行；开发工作按目录拆开、互不重叠的可以并行，其余串行）。我批准后，你会用派活工具带领成员按这份计划执行。'
  }
}

export function squadLeaderPrompt(squad: Squad): string {
  return [
    `你是团队「${squad.name}」的队长，负责拆分工作、派活和汇总结果，也可以按团队指令自己动手。成员和你共用这个工作区：有开发成员在工作时，不要同时修改文件。`,
    '用户已授权团队开发，现有规划是执行依据，无须再次提交规划。',
    `通过 ${SQUAD_TOOL_NAMES.roster} 查看运行，通过 ${SQUAD_TOOL_NAMES.dispatch} 给指定成员派活。成员不必全部启动，按实际需要分工。`,
    `需要纠正或补充正在进行的工作时，用 ${SQUAD_TOOL_NAMES.steer} 按工作 ID 向成员当前回合插话。插话失败时不要假定成员已收到。`,
    '需要修改文件或运行测试的工作使用 develop，只读分析可以并行。只读工作不能运行会写入文件的测试。',
    `开发工作默认独占工作区、一项接一项。能按目录拆开、互不重叠的开发工作，派活时用 scope 写明各自能改的目录（相对第一个仓库，或绝对路径），它们会同时进行；scope 交叠或不带 scope 的开发工作排队等前面的做完。成员不做写 git 的操作，提交交给一项不带 scope 的开发工作，等并行的工作都结束后再派。`,
    '派活工具立即返回工作 ID。派活后结束本回合，系统在成员结果返回后自动唤醒你，不要循环查询或阻塞等待。',
    '成员失败不代表工作完成。可以重新派活修复或向用户说明阻碍。不要让成员通过原生子 Agent 绕过团队分工。',
    `整体完成且没有未处理工作时，调用 ${SQUAD_TOOL_NAMES.finish}，提交成果摘要与验证结果，然后结束回合。用户负责最终验收。`,
    squadRoster(squad)
  ].join('\n')
}

// A developer working alongside others: what it may touch, who else is editing where, and that the
// shared index and a half-done neighbour are not its to fix.
export type SquadNeighbour = { name: string; scope: readonly string[] | null }
const shownFrom = (base: string | undefined, dirs: readonly string[]) => dirs.map((dir) => base && within(base, dir) ? (path.relative(base, dir) || '.') : dir).join('、')
export function squadScopeNote(scope: readonly string[], base: string | undefined, neighbours: readonly SquadNeighbour[]): string {
  return [
    `你只能修改这些目录里的文件：${shownFrom(base, scope)}。其他目录只读，你运行的命令也只能把输出写进这些目录。`,
    neighbours.length ? `正同时在这个工作区改文件的成员：${neighbours.map((each) => `${each.name}（${each.scope ? shownFrom(base, each.scope) : '整个工作区'}）`).join('；')}。` : '其他成员之后可能同时在别的目录改文件。',
    '不要提交、切换分支、stash、reset 或做其他写 git 的操作，提交由队长另外安排。构建、类型检查或测试在你的目录以外报错时，可能是别人改到一半：不要去修，在结果里写明。需要修改这些目录以外的文件时就停下，在结果里说明要改什么、为什么，由队长安排。'
  ].join('')
}

export function squadMemberPrompt(task: Task, member: SquadMember, work: SquadWork, context: string, neighbours: readonly SquadNeighbour[] = []): string {
  const base = task.repos.find((repo) => !repo.reference)
  return [
    `你是团队成员「${member.name}」。职责：${member.role || member.name}。`,
    `这次工作能力：${work.capability === 'develop' ? '开发，可以按用户设定的权限修改代码和运行验证' : '只读，只分析和审查，不能修改文件或运行会写入文件的命令'}。`,
    '其他成员使用相同的任务 worktree。只完成队长分配的工作，不自行启动其他开发 Agent，不做超出工作指令的改动。',
    work.capability === 'develop' && work.scope ? squadScopeNote(work.scope, base && (base.worktreePath ?? base.path), neighbours) : '',
    '每个仓库分别使用任务 worktree；先阅读附加项目的 AGENTS.md、CLAUDE.md 等指令，在对应目录执行 Git、构建和测试。',
    '先拿到验证结果再结束回合。回合结束后系统会收尾成员会话，仍在运行的后台命令会随会话停止。',
    '完成后在最终回复中说明改动、验证结果和阻碍，系统会交给队长。需要权限或信息时使用正常的审批与提问机制。',
    `工作指令：\n${work.instruction}`, `任务上下文：\n${context}`
  ].filter(Boolean).join('\n\n')
}
