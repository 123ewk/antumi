import type { PluginData } from './plugin-data'
import type { PluginHostHandlers } from './plugin-host'

// storage.*: a plugin's own key-value data, which needs no scope.
export function pluginStorageMethods(data: PluginData): PluginHostHandlers {
  return {
    'storage.get': async ({ key }, { manifest }) => {
      const value = await data.get(manifest.id, key)
      return value === undefined ? {} : { value }
    },
    'storage.set': async ({ key, value }, { manifest }) => {
      await data.set(manifest.id, key, value)
      return {}
    },
    'storage.delete': async ({ key }, { manifest }) => ({ deleted: await data.delete(manifest.id, key) }),
    'storage.keys': async ({ prefix }, { manifest }) => ({ keys: await data.keys(manifest.id, prefix) })
  }
}
