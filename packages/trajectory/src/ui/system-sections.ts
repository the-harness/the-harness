import type { TrajectorySystemSection } from '../types.ts'

export interface ParsedSkillItem {
  name: string
  description: string
  location?: string
}

export interface ParsedProjectInstruction {
  path: string
  content: string
}

export interface ParsedSystemSection {
  id?: string
  title: string
  action?: 'added' | 'updated' | 'removed'
  kind: 'markdown' | 'cwd' | 'skills' | 'project_context' | 'empty'
  markdown?: string
  cwd?: string
  skillsIntro?: string
  skills?: readonly ParsedSkillItem[]
  projectIntro?: string
  projectInstructions?: readonly ParsedProjectInstruction[]
}

const SECTION_TITLES: Readonly<Record<string, string>> = {
  preamble: 'Preamble',
  tools: 'Tools',
  rules: 'Rules',
  project_context: 'Project Context',
  skills: 'Skills',
  cwd: 'Working Directory',
}

function titleForId(id: string | undefined): string {
  if (!id) return 'System Prompt'
  return SECTION_TITLES[id] ?? id
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase())
}

function unescapeXml(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
}

function unwrapOuterTag(raw: string): { tag?: string; body: string } {
  const trimmed = raw.trim()
  const match = /^<([a-zA-Z_][\w-]*)>\s*([\s\S]*?)\s*<\/\1>$/.exec(trimmed)
  if (!match) return { body: trimmed }
  return { tag: match[1], body: match[2] ?? '' }
}

function extractTagValue(block: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`).exec(block)
  return match ? unescapeXml(match[1]!.trim()) : undefined
}

function parseSkillsBody(body: string): { intro?: string; skills: ParsedSkillItem[] } | null {
  const availMatch = /<available_skills>([\s\S]*?)<\/available_skills>/.exec(body)
  if (!availMatch) return null
  const intro = body.slice(0, availMatch.index).trim() || undefined
  const skills: ParsedSkillItem[] = []
  const skillRe = /<skill>([\s\S]*?)<\/skill>/g
  let m: RegExpExecArray | null
  while ((m = skillRe.exec(availMatch[1] ?? '')) !== null) {
    const block = m[1] ?? ''
    const name = extractTagValue(block, 'name')
    if (!name) continue
    skills.push({
      name,
      description: extractTagValue(block, 'description') ?? '',
      location: extractTagValue(block, 'location'),
    })
  }
  return skills.length > 0 ? { intro, skills } : null
}

function parseProjectContextBody(
  body: string,
): { intro?: string; instructions: ParsedProjectInstruction[] } | null {
  const re = /<project_instructions\s+path="([^"]*)">\s*([\s\S]*?)\s*<\/project_instructions>/g
  const instructions: ParsedProjectInstruction[] = []
  let firstIndex: number | undefined
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) {
    if (firstIndex === undefined) firstIndex = m.index
    instructions.push({
      path: m[1] ?? '',
      content: (m[2] ?? '').trim(),
    })
  }
  if (instructions.length === 0) return null
  const intro = body.slice(0, firstIndex).trim() || undefined
  return { intro, instructions }
}

function parseSection(section: TrajectorySystemSection): ParsedSystemSection {
  const { tag, body } = unwrapOuterTag(section.content)
  const id = section.id ?? tag
  const title = titleForId(id)

  if (body === '') {
    return { id, title, action: section.action, kind: 'empty' }
  }
  if (id === 'cwd' || tag === 'cwd') {
    return { id, title, action: section.action, kind: 'cwd', cwd: body }
  }

  const parsedSkills = parseSkillsBody(body)
  if (parsedSkills) {
    return {
      id,
      title,
      action: section.action,
      kind: 'skills',
      skillsIntro: parsedSkills.intro,
      skills: parsedSkills.skills,
    }
  }

  const parsedProject = parseProjectContextBody(body)
  if (parsedProject) {
    return {
      id,
      title,
      action: section.action,
      kind: 'project_context',
      projectIntro: parsedProject.intro,
      projectInstructions: parsedProject.instructions,
    }
  }

  return {
    id,
    title,
    action: section.action,
    kind: 'markdown',
    markdown: body,
  }
}

function splitRawPromptIntoSections(raw: string): TrajectorySystemSection[] {
  const trimmed = raw.trim()
  if (trimmed === '') return []
  const blockRe = /<([a-zA-Z_][\w-]*)>\s*[\s\S]*?\s*<\/\1>/g
  const result: TrajectorySystemSection[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(trimmed)) !== null) {
    const before = trimmed.slice(cursor, match.index).trim()
    if (before) result.push({ id: cursor === 0 ? 'preamble' : undefined, content: before })
    result.push({ id: match[1], content: match[0] })
    cursor = match.index + match[0].length
  }
  const rest = trimmed.slice(cursor).trim()
  if (rest) result.push({ id: result.length === 0 ? 'preamble' : undefined, content: rest })
  return result
}

export function parseSystemSections(
  sections?: readonly TrajectorySystemSection[],
  rawFallback?: unknown,
): ParsedSystemSection[] {
  if (sections && sections.length > 0) {
    return sections.map(parseSection)
  }
  if (typeof rawFallback === 'string' && rawFallback.trim() !== '') {
    return splitRawPromptIntoSections(rawFallback).map(parseSection)
  }
  return []
}
