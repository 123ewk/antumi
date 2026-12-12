import type { PluginCommandArgs, PluginViewAction, PluginViewTarget } from '@antumi/protocol'

type Values = Record<string, string | boolean>

// What a view's button runs: its command with what the user is looking at. The keys that are
// the app's own (the target, the view) win over anything the plugin put in the action's args. A
// chat card belongs to no declared view (view null), so it names none.
export function actionCommandArgs(action: Pick<PluginViewAction, 'args'>, view: string | null, values: Values | undefined, target: PluginViewTarget | null | undefined): PluginCommandArgs {
  const { target: _target, view: _view, ...own } = action.args ?? {}
  return { ...own, ...(view ? { view: { id: view, ...(values && Object.keys(values).length > 0 ? { values } : {}) } } : {}), ...(target ? { target } : {}) }
}
