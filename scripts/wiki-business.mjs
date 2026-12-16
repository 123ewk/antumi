const core = name => `packages/core/src/${name}.ts`
const protocol = name => `packages/protocol/src/${name}.ts`

export const topics = [
  {
    id: 'archive', title: '闲置对话归档', summary: '定时扫描、置顶排除、恢复后的计时',
    sources: [core('main'), core('conversation-auto-archive'), core('conversation-store'), core('conversation-service')],
    body: 'main 接入设置和归档动作。ConversationAutoArchive 以闲置天数计算截止时间，交给会话库筛选。置顶不参与，刚恢复的对话按恢复和更新中较晚的时间计算。'
  },
  {
    id: 'attachments', title: '附件回收', summary: '手动清扫、删除对话与草稿保护期',
    sources: [core('rpc-handlers'), core('attachment-sweep'), core('conversation-service'), core('attachment-store')],
    body: '手动清扫从 RPC 进入，删除对话仅考虑被释放的附件。AttachmentSweeper 按不同保护期筛选未引用文件，删除前重新检查数据库引用与文件时间。'
  },
  {
    id: 'queue', title: '排队消息撤回', summary: '编辑回执、重复操作与投递状态',
    sources: [core('rpc-handlers'), core('conversation-service'), core('chat-host'), core('chat-queue')],
    body: '撤回编辑要求消息仍在队列。会话服务先查历史阶段的编辑回执，聊天宿主检查当前队列和投递状态。已投递与已成功撤回不是同一种结果。'
  },
  {
    id: 'moves', title: '看板手动移动', summary: '状态转换表、启动中与团队忙碌限制',
    sources: [protocol('task'), core('task-service'), core('rpc-handlers')],
    body: '手动移动使用协议层允许表，启动和验收不能混为一谈。TaskService 除校验目标状态，还要检查正在启动、团队忙碌和委派写入。'
  },
  {
    id: 'schedule', title: '任务定时启动', summary: '依赖未完成、只读规划和无人值守执行',
    sources: [core('schedule-service'), core('task-service'), protocol('schedule'), protocol('task')],
    body: '任务服务区分有人启动和无人值守。普通启动可先只读规划；定时启动还需检查依赖是否全部验收，待审核不等于完成。'
  },
  {
    id: 'worktrees', title: '工作树自动清理', summary: '归档时限、在用目录和残留文件',
    sources: [core('main'), core('worktree-auto-clean'), core('worktree-service'), protocol('worktree')],
    body: 'main 将闲置筛选和清理接入定时任务。工作树服务仍会排除正在使用的目录和需保留的残留文件，到期不保证清理。'
  }
]

export const cases = [
  {
    topic: 'archive', question: '闲置会话何时自动归档？置顶和刚恢复的会话呢？',
    pattern: 'autoArchive|idleSince',
    evidence: [
      [core('main'), 'conversationsStore.idleSince(before)'],
      [core('conversation-auto-archive'), 'this.idleSince(this.now() - days * DAY_MS)'],
      [core('conversation-store'), 'archived_at IS NULL AND pinned_at IS NULL'],
      [core('conversation-store'), 'MAX(updated_at, COALESCE(restored_at, 0))']
    ]
  },
  {
    topic: 'attachments', question: '删除会话和手动清理附件，为什么保留时间不同？清理时还会检查什么？',
    pattern: 'GRACE_MS|graceMs|attachmentSweeper',
    evidence: [
      [core('rpc-handlers'), 'attachments.sweeper.sweep(SWEEP_GRACE_MS)'],
      [core('conversation-service'), 'sweep(FREED_ATTACHMENT_GRACE_MS, mentioned)'],
      [core('attachment-sweep'), 'SWEEP_GRACE_MS = 7 * 86_400_000'],
      [core('attachment-sweep'), 'FREED_ATTACHMENT_GRACE_MS = 60 * 60_000'],
      [core('attachment-sweep'), 'current.has(file.id)'],
      [core('attachment-sweep'), 'this.now() - info.mtimeMs < graceMs']
    ]
  },
  {
    topic: 'queue', question: '排队消息撤回编辑时，重复点击和消息已经发出分别怎么办？',
    pattern: 'cancelQueued|requireQueued|chat-nothing-queued',
    evidence: [
      [core('rpc-handlers'), 'conversations.cancelQueued(id, ref, requireQueued)'],
      [core('conversation-service'), 'this.chats.queueEditRecorded('],
      [core('chat-host'), "delivery !== null && delivery !== 'undelivered'"],
      [core('chat-host'), "throw new Rejection('chat-nothing-queued', 'the message is no longer waiting"]
    ]
  },
  {
    topic: 'moves', question: '任务能直接从待办拖到执行中吗？团队还在工作时能拖到完成吗？',
    pattern: 'manualMoves|checkMove|MANUAL_MOVES',
    evidence: [
      [protocol('task'), "pending: ['done']"],
      [protocol('task'), 'MANUAL_MOVES[task.status].includes(to)'],
      [core('task-service'), 'const blocker = checkMove(task, status)'],
      [core('task-service'), "this.squads?.busy(task.id)) throw new Rejection('squad-busy')"]
    ]
  },
  {
    topic: 'schedule', question: '依赖还在待验收时，为什么任务可以先规划，却不能按时自动执行？',
    pattern: 'dependencies-unfinished|checkScheduleTask|startKind',
    evidence: [
      [core('task-service'), 'unattended ? checkScheduleTask('],
      [protocol('schedule'), "startKind(dependencies) === 'plan' ? 'dependencies-unfinished'"],
      [protocol('task'), "dependency.status === 'done') ? 'execute' : 'plan'"]
    ]
  },
  {
    topic: 'worktrees', question: '归档已过清理期限，为什么工作目录还在？保留哪些例外？',
    pattern: 'worktreeClean|checkCleanWorktree|worktreeAutoClean|keptLeftovers',
    evidence: [
      [core('main'), 'worktrees.idle(before)'],
      [core('worktree-service'), 'since == null || since > before || checkCleanWorktree(worktree, null)'],
      [core('worktree-service'), 'conversation.projectPaths.includes(real)'],
      [core('worktree-service'), 'keptLeftovers(worktree.path, worktree.repo)']
    ]
  }
]
