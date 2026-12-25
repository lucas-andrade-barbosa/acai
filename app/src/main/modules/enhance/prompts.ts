import type { Template } from '@shared/types'
import { DATA_RULE, fence, inert, languageName, show, type Line } from '../../material'

export interface About { title: string; when: string; people: string[]; folders: { name: string; instructions: string }[]; me: string }

const pointers = (point: string): string => `Lines are numbered. End each ${point} with the number of the line that supports it in double brackets, such as [[12]] or [[12, 31]]; use the N numbers, such as [[N2]], for lines of <own_notes>. Point only to lines that say it.`

const STYLE = {
  length: { short: 'Keep the notes short: only what matters most, in as few words as it takes. Every decision and task still belongs in them.', full: 'Make the notes full: every subject with its reasons, numbers, views and details, so that nobody has to go back to the transcript.' },
  tone: { formal: 'Write in a formal, neutral register, as for an official record.', plain: 'Write in plain, everyday words, with short sentences and no jargon that was not used in the meeting.' },
}

export function writePrompt(o: { about: About; own: Line[]; material: string; condensed: boolean; template: Template | null; instructions: string; language: string | null; /** in the person's words */ tasks?: string[] }): { system: string; user: string } {
  const { about, template } = o
  const { length, shape, tone } = template?.style ?? {}
  const how = [length && STYLE.length[length], tone && STYLE.tone[tone]].filter(Boolean).join(' ')
  const system = [
    'You write the notes of a meeting for a person who was in it. They will read them weeks later to recall what was decided, why, and what happens next.',
    [
      '- Say only what the material supports. Leave out what is unclear instead of guessing, and never fill a section just because it exists.',
      '- Prefer specifics: names, numbers, dates, reasons, and who will do what by when. Drop greetings, small talk and repetition.',
      o.own.length ? '- <own_notes> is what the person typed during the meeting and shows what matters to them. Cover every point in it, keep their wording and spelling of names, and complete each one with details from the transcript.' : '',
      '- When nobody took a task or no date was said, write the task without a name or a date. Do not infer either.',
      '- When the deadline of a task falls on a day, end its brackets with that day, counted from the day of the meeting: "(by Friday, 2031-02-28)". Leave it out when what was said does not give a day.',
      o.tasks?.length ? '- <tasks> are tasks of this meeting that the person already works with. Where the meeting has one of them, write it once and with exactly those words.' : '',
      '- Voices marked "Other" may be several people. Give a name to what one of them said only when the conversation makes it certain.',
      '- Transcripts contain recognition mistakes. Correct obvious ones from context, using the names of the people and the title.',
      '- "Me" in the transcript is the person you write for; call the others by name when the name is known.',
      `- ${pointers(shape === 'text' ? 'sentence' : 'point')}`,
    ].filter(Boolean).join('\n'),
    [
      `Format: Markdown. Start directly with the first "###" heading, with no title and no introduction. Under each heading, ${shape === 'text' ? 'running text in short paragraphs, with no bullets except for tasks' : 'short "-" bullets; indent by two spaces for detail'}. Write tasks as "- [ ] who: what (deadline)". No tables, no closing remarks.`,
      template?.sections.length
        ? 'Use the sections the person asked for in <sections>, in that order and with those titles, translated if the notes are in another language. Skip one that has nothing to say. Add one more section only for something important that fits nowhere.'
        : 'Choose three to six sections named after the subjects that were discussed, and finish with one for next steps if there are any.',
    ].join(' '),
    o.language ? `Write in ${languageName(o.language)}.` : 'Write in the language most of the meeting was held in.',
    DATA_RULE,
  ].join('\n\n')

  const user = [
    fence('meeting', [`Title: ${about.title || '(none)'}`, `When: ${about.when}`, about.people.length ? `People: ${about.people.join(', ')}` : ''].filter(Boolean).map(inert).join('\n')),
    // facts about the person, fenced as data by whoever wrote them down
    about.me,
    o.own.length ? fence('own_notes', show(o.own)) : '',
    o.tasks?.length ? fence('tasks', o.tasks.map((t) => `- ${inert(t)}`).join('\n')) : '',
    fence(o.condensed ? 'meeting_points' : 'transcript', o.material || '(nothing was recorded)'),
    // the parts below are the person's own instructions, so they come last and outside the data
    ...about.folders.filter((f) => f.instructions.trim()).map((f) => `The person's instructions for notes in the folder "${f.name}":\n${f.instructions}`),
    template?.context.trim() ? `The person's instructions for this kind of meeting (${template.name}):\n${template.context}` : '',
    how ? `How the person wants these notes written: ${how}` : '',
    template?.sections.length ? `<sections>\n${template.sections.map((s, i) => `${i + 1}. ${s.title}${s.instructions.trim() ? `: ${s.instructions.trim()}` : ''}`).join('\n')}\n</sections>` : '',
    o.instructions.trim() ? `The person asks for this in particular:\n${o.instructions.trim()}` : '',
    'Write the notes now.',
  ].filter(Boolean).join('\n\n')
  return { system, user }
}

/** One part of a meeting too long for the model: keep what notes could need, and the numbers. */
export function condensePrompt(part: string, at: number, of: number, again: boolean): { system: string; user: string } {
  return {
    system: [
      `You prepare part ${at} of ${of} of a long meeting for someone who will write its notes without seeing it.`,
      `List in "-" bullets, in the order it happened, everything that notes could need: subjects, facts, numbers, dates, decisions with their reasons, disagreements, open questions, and who promised what. ${again ? 'Merge repeated points and drop the least important ones; use at most half the length.' : 'Skip small talk.'} Name who said it when it matters.`,
      'Lines are numbered. End each bullet with the number of the line it comes from in double brackets, such as [[12]].',
      'Write in the language of the material. Bullets only.',
      DATA_RULE,
    ].join('\n\n'),
    user: `${fence(again ? 'meeting_points' : 'transcript', part)}\n\nWrite the bullets now.`,
  }
}

export function titlePrompt(notes: string, language: string | null): { system: string; user: string } {
  return {
    system: `Name a meeting from its notes in three to eight words, the way a person would write it in a calendar: the subject, and the other person or company if one stands out. ${language ? `Write in ${languageName(language)}.` : 'Use the language of the notes.'} Answer with the name only: no quotation marks, no full stop, no date.\n\n${DATA_RULE}`,
    user: fence('notes', inert(notes)),
  }
}
