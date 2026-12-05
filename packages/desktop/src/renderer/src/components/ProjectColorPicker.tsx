import { t } from '../i18n'
import { usePreferences } from '../preferences'
import { PROJECT_COLORS, projectColorKey, setProjectColor } from '../project-colors'
import { ChatPicker } from './ChatPicker'

export function ProjectColorPicker({ path }: { path: string }) {
  const key = projectColorKey(path)
  const chosen = usePreferences((state) => state.projectColors[key])
  const auto = usePreferences((state) => state.projectMarks[key]?.color ?? PROJECT_COLORS[0])
  const swatch = (color: string) => <span className="project-color-swatch" data-project-color={color} />
  return <ChatPicker
    label={t('ProjectColor.label')}
    placeholder={t('ProjectColor.default')}
    value={chosen ?? 'default'}
    placement="below"
    size="large"
    options={[
      { value: 'default', label: t('ProjectColor.default'), icon: swatch(auto) },
      ...PROJECT_COLORS.map((color) => ({ value: color, label: t(`ProjectColor.${color}`), icon: swatch(color) }))
    ]}
    onChange={(value) => setProjectColor(path, value)}
  />
}
