import { useState } from 'react'
import { useProjectIcon } from '../project-icons'
import { useProjectMark } from '../project-marks'

// The project's own icon when it keeps one, else its letters on its colour.
export function ProjectIcon({ path }: { path: string }) {
  const { text, color } = useProjectMark(path)
  const icon = useProjectIcon(path)
  const [broken, setBroken] = useState<string | null>(null)
  if (icon && broken !== icon) {
    return <span className="project-icon" data-image="" aria-hidden="true"><img src={icon} alt="" draggable={false} onError={() => setBroken(icon)} /></span>
  }
  return <span className="project-icon" data-project-color={color} data-wide={Array.from(text).length > 1 || undefined} aria-hidden="true">{text}</span>
}
