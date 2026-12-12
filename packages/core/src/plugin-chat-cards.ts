import { isLocked, PLUGIN_CARD_LIMITS, PLUGIN_CHAT_CARDS_READ, pluginViewProblem, type ChatItem, type Conversation, type PluginView } from '@antumi/protocol'
import { pluginSendBlocker, SEND_BLOCKED } from './plugin-conversations'
import { PluginHostError, type PluginHostHandlers } from './plugin-host'
import type { PluginRateLimits } from './plugin-rate-limits'
import { notFound, reading, refusal, refusing } from './plugin-refusal'

// A chat item as one client is sent it: a plugin's card as it is to a client that reads cards,
// and to any other (a phone, an older desktop) an info notice of its fallback under the same id,
// so its paging and its updates of the item still line up.
export function chatItemsFor(client: { mobile?: unknown; reads?: ReadonlySet<string> }, items: ChatItem[]): ChatItem[] {
  if (!items.some((item) => item.kind === 'pluginCard') || (!client.mobile && client.reads?.has(PLUGIN_CHAT_CARDS_READ))) return items
  return items.map((item) => item.kind === 'pluginCard'
    ? { id: item.id, stageId: item.stageId, revision: item.revision, at: item.at, kind: 'notice', level: 'info', text: item.fallback }
    : item)
}

export type PluginCardDeps = {
  chats: { get(id: string): Conversation; addPluginCard(id: string, card: { plugin: string; view: PluginView; fallback: string }): Promise<string> }
  limits: Pick<PluginRateLimits, 'take'>
}

// chat.card: where the plugin could send a message, and counted as one.
export function pluginCardMethods(deps: PluginCardDeps): PluginHostHandlers {
  return {
    'chat.card': async ({ conversationId, view, fallback }, { manifest }) => {
      const conversation = await reading(`会话 ${conversationId}`, () => deps.chats.get(conversationId))
      if (isLocked(conversation)) throw notFound(`会话 ${conversationId}`)
      const problem = pluginViewProblem(view, PLUGIN_CARD_LIMITS, new Set((manifest.contributes.commands ?? []).map((command) => command.id)))
      if (problem) throw new PluginHostError('invalid-params', problem)
      deps.limits.take(manifest.id, 'message')
      const blocker = pluginSendBlocker(conversation)
      if (blocker) return refusal(blocker, SEND_BLOCKED[blocker])
      return refusing(async () => ({ ok: true as const, id: await deps.chats.addPluginCard(conversationId, { plugin: manifest.id, view, fallback }) }))
    }
  }
}
