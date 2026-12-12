import { useEffect, useId, useRef, useState } from 'react'
import type { PluginInfo, PluginSettingField, PluginSettingsState } from '@antumi/protocol'
import { useOccludesBrowser } from '../browser-occlusion'
import { perform } from '../core-store'
import { getLocale, t } from '../i18n'
import { pluginName } from '../plugin-name'
import { errorField, initialForm, localizedField, settingsChange, settingsDirty, settingsErrors, type SettingsForm } from '../plugin-settings-form'
import { CloseIcon } from './icons'
import { Toggle } from './SettingsControls'

// A plugin's own settings, drawn from the fields it declares. A secret never comes back: it shows
// only that one is set, and is replaced or cleared.
export function PluginSettingsDialog({ plugin, onClose }: { plugin: PluginInfo; onClose: () => void }) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const ids = useId()
  const [state, setState] = useState<PluginSettingsState | null>(null)
  const [form, setForm] = useState<SettingsForm | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close() }, [])
  useEffect(() => {
    let current = true
    void perform((rpc) => rpc.call('plugins.settings', { id: plugin.id }), () => { if (current) setFailed(true) }).then((loaded) => {
      if (!current || !loaded) return
      setState(loaded)
      setForm(initialForm(loaded))
    })
    return () => { current = false }
  }, [plugin.id])

  const fields = state?.fields ?? []
  const dirty = state !== null && form !== null && settingsDirty(state, form)
  const edit = (patch: (current: SettingsForm) => SettingsForm, key: string) => {
    setForm((current) => current && patch(current))
    setErrors(({ [key]: _gone, ...rest }) => rest)
    setFormError(null)
  }
  const setValue = (key: string, value: string | boolean) => edit((current) => ({ ...current, values: { ...current.values, [key]: value } }), key)
  const setSecret = (key: string, secret: SettingsForm['secrets'][string]) => edit((current) => ({ ...current, secrets: { ...current.secrets, [key]: secret } }), key)

  const save = async () => {
    if (!state || !form || saving) return
    const found = settingsErrors(state, form)
    setErrors(found)
    setFormError(null)
    if (Object.keys(found).length > 0) return
    setSaving(true)
    try {
      const saved = await perform((rpc) => rpc.call('plugins.saveSettings', { id: plugin.id, values: settingsChange(state, form) }), (message) => {
        const key = errorField(message, fields)
        if (key) setErrors({ [key]: message })
        else setFormError(message)
      })
      if (saved) onClose()
    } finally { setSaving(false) }
  }

  const control = (field: PluginSettingField) => {
    const own = localizedField(field, getLocale())
    const id = `${ids}-${field.key}`
    const error = errors[field.key]
    const described = `${id}-hint`
    const common = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': described, disabled: saving }
    if (field.type === 'boolean') {
      return <div key={field.key} className="settings-field plugin-setting-toggle">
        <div className="plugin-setting-toggle-text">
          <span id={`${id}-label`} className="settings-field-label">{own.label}</span>
          {own.hint && <p id={described} className="settings-field-hint">{own.hint}</p>}
        </div>
        <Toggle labelId={`${id}-label`} checked={form?.values[field.key] === true} disabled={saving} onChange={(on) => setValue(field.key, on)} />
      </div>
    }
    const value = String(form?.values[field.key] ?? '')
    const className = own.mono ? 'input mono' : 'input'
    let input
    if (field.type === 'secret') {
      const draft = form?.secrets[field.key] ?? { edit: 'keep' as const, value: '' }
      const isSet = state?.secrets[field.key] === true
      input = isSet && draft.edit !== 'replace'
        ? <div className="plugin-secret">
          <span className="plugin-secret-state" data-cleared={draft.edit === 'clear' || undefined}>{draft.edit === 'clear' ? t('PluginSettingsForm.secretWillClear') : t('PluginSettingsForm.secretSet')}</span>
          {draft.edit === 'clear'
            ? <button type="button" className="button ghost" disabled={saving} onClick={() => setSecret(field.key, { edit: 'keep', value: '' })}>{t('PluginSettingsForm.undo')}</button>
            : <>
              <button type="button" className="button ghost" disabled={saving} onClick={() => setSecret(field.key, { edit: 'replace', value: '' })}>{t('PluginSettingsForm.replace')}</button>
              <button type="button" className="button ghost" disabled={saving} onClick={() => setSecret(field.key, { edit: 'clear', value: '' })}>{t('PluginSettingsForm.clear')}</button>
            </>}
        </div>
        : <div className="plugin-secret">
          <input {...common} className={`${className} plugin-secret-input`} type="password" autoComplete="off" spellCheck={false} value={draft.value} placeholder={own.placeholder ?? t('PluginSettingsForm.secretPlaceholder')}
            onChange={(event) => setSecret(field.key, { edit: 'replace', value: event.target.value })} />
          {isSet && <button type="button" className="button ghost" disabled={saving} onClick={() => setSecret(field.key, { edit: 'keep', value: '' })}>{t('ChatCommandSettings.cancel')}</button>}
        </div>
    } else if (field.type === 'textarea') {
      input = <textarea {...common} className={`${className} settings-textarea`} rows={4} value={value} placeholder={own.placeholder} spellCheck={false} onChange={(event) => setValue(field.key, event.target.value)} />
    } else if (field.type === 'select') {
      input = <select {...common} className="input" value={value} onChange={(event) => setValue(field.key, event.target.value)}>
        {!field.required && <option value="" />}
        {value !== '' && !own.options?.some((option) => option.value === value) && <option value={value}>{value}</option>}
        {own.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    } else {
      input = <input {...common} className={className} type={field.type === 'url' ? 'url' : 'text'} value={value} placeholder={own.placeholder} autoComplete="off" spellCheck={false} onChange={(event) => setValue(field.key, event.target.value)} />
    }
    return <div key={field.key} className="settings-field">
      <label className="settings-field-label" htmlFor={id}>{own.label}{field.required && <span className="plugin-setting-required" aria-hidden="true"> *</span>}</label>
      {input}
      {own.hint && <p id={described} className="settings-field-hint">{own.hint}</p>}
      {error && <p className="settings-field-hint plugin-setting-error" role="alert">{error}</p>}
    </div>
  }

  return <dialog ref={dialog} className="modal plugin-settings-dialog" aria-labelledby={`${ids}-title`} onCancel={(event) => { event.preventDefault(); if (!saving) onClose() }}>
    <form className="modal-body" noValidate onSubmit={(event) => { event.preventDefault(); void save() }}>
      <header className="modal-header"><h2 id={`${ids}-title`}>{t('PluginSettingsForm.title', { name: pluginName(plugin) })}</h2><button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} disabled={saving} onClick={onClose}><CloseIcon /></button></header>
      {!state && <p className="muted" role="status">{failed ? t('PluginSettingsForm.loadFailed') : t('PluginSettingsForm.loading')}</p>}
      {state && fields.map(control)}
      {formError && <p className="settings-status" role="alert">{formError}</p>}
      <footer className="modal-footer">
        <button className="button primary" type="submit" disabled={saving || !state || !dirty}>{saving ? t('PluginSettings.processing') : t('PluginSettingsForm.save')}</button>
        <button className="button" type="button" disabled={saving} onClick={onClose}>{t('ChatCommandSettings.cancel')}</button>
      </footer>
    </form>
  </dialog>
}
