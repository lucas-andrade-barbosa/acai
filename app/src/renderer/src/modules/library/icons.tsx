import { BookOpen, Briefcase, Building2, CalendarDays, CircleDollarSign, Code, Compass, Flag, Folder as FolderIcon, GraduationCap, Handshake, Heart, House, Lightbulb, Megaphone, MessagesSquare, Palette, Rocket, Scale, Search, Star, Target, Users, Wrench, type LucideIcon } from 'lucide-react'
import type { Tag } from '@shared/types'

/** Folder icons by the name stored in the database. */
export const FOLDER_ICONS: Record<string, LucideIcon> = {
  folder: FolderIcon, briefcase: Briefcase, building: Building2, users: Users, handshake: Handshake, target: Target, rocket: Rocket, flag: Flag, money: CircleDollarSign, megaphone: Megaphone, messages: MessagesSquare, calendar: CalendarDays,
  code: Code, wrench: Wrench, palette: Palette, lightbulb: Lightbulb, search: Search, compass: Compass, book: BookOpen, graduation: GraduationCap, scale: Scale, house: House, heart: Heart, star: Star,
}
export const folderIcon = (name: string | null): LucideIcon => (name && FOLDER_ICONS[name]) || FolderIcon

/** Tag colours are design roles, so they follow the theme. */
export const TAG_COLORS = ['ink-3', 'accent', 'danger', 'warning', 'success'] as const
export const tagColor = (tag: Pick<Tag, 'color'>): string => `var(--${(TAG_COLORS as readonly string[]).includes(tag.color ?? '') ? tag.color : 'ink-3'})`
export const Dot = ({ tag }: { tag: Pick<Tag, 'color'> }) => <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: tagColor(tag) }} />
