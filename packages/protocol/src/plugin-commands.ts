import { z } from 'zod'

// What a plugin's backend does when the user asks (contributes.commands), and where menus offer it
// (contributes.menus, by command id).
export const PluginCommandId = z.string().regex(/^[a-z][a-zA-Z0-9.-]{0,63}$/)
const Title = z.string().min(1).max(64)
export const PluginCommand = z.object({ id: PluginCommandId, title: Title, translations: z.object({ en: z.object({ title: Title.optional() }) }).optional() })
export type PluginCommand = z.infer<typeof PluginCommand>
export const PLUGIN_MENU_PLACES = ['task', 'conversation', 'message', 'file'] as const
const MenuItems = z.array(PluginCommandId).max(16).refine((ids) => new Set(ids).size === ids.length)
export const PluginMenus = z.object({ task: MenuItems.optional(), conversation: MenuItems.optional(), message: MenuItems.optional(), file: MenuItems.optional() })
export type PluginMenus = z.infer<typeof PluginMenus>
// What a command's run may tell the user: a line to show, a link to open.
export const PluginCommandResult = z.object({
  notice: z.string().max(500).optional(),
  open: z.string().max(4096).refine((value) => {
    try { return ['http:', 'https:'].includes(new URL(value).protocol) } catch { return false }
  }).optional()
})
export type PluginCommandResult = z.infer<typeof PluginCommandResult>
