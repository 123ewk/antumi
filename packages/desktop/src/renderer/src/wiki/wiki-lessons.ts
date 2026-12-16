import type { WikiIndexEntry } from '@antumi/protocol'

type LessonPage = Pick<WikiIndexEntry, 'pageId' | 'title' | 'updatedAt' | 'status' | 'lessonSymptoms'>

export function lessonLinks<Page extends LessonPage>(pages: readonly Page[], query: string) {
  const needle = query.trim().toLowerCase()
  return pages
    .filter(page => page.status !== 'archived' && page.status !== 'empty' && page.lessonSymptoms?.length)
    .sort((first, second) => second.updatedAt - first.updatedAt)
    .flatMap(page => (page.lessonSymptoms ?? [])
      .filter(symptom => !needle || [symptom, page.title, page.pageId].some(text => text.toLowerCase().includes(needle)))
      .map(symptom => ({ page, symptom })))
}
