import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Company, Person } from '../types'

/** `notes` and `lastMeeting` ignore notes in the trash */
export interface PersonItem extends Person { companyName: string | null; notes: number; lastMeeting: number | null }
/** `otherEmails` are addresses left by merges; they still mean this person */
export interface PersonDetail extends PersonItem { otherEmails: string[] }
export interface CompanyItem extends Company { people: number; notes: number; lastMeeting: number | null }

/** Longer than what the page lets someone type, as merging joins the texts of several records. */
const about = z.string().max(500_000).optional()
const id = z.object({ id: z.string() })
const merge = z.object({ keep: z.string(), remove: z.array(z.string()).min(1).max(100) })
const page = {
  query: z.string().max(200).default(''), sort: z.enum(['recent', 'name']).default('recent'),
  offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(5000).default(60),
}
const text = (max: number) => z.string().trim().max(max).nullable().optional()
const name = z.string().trim().min(1).max(200)
const person = {
  email: z.email().max(320).nullable().optional(), jobTitle: text(200), linkedin: text(500), about,
  /** by name; an unknown name creates the company */
  company: text(200),
}
const company = { domain: text(253), about }

export const peopleContract = defineContract('people', {
  /** people known only from notes in the trash are left out unless `trashed` is given */
  list: method(z.object({ ...page, companyId: z.string().optional(), trashed: z.boolean().default(false) })).returns<{ items: PersonItem[]; total: number }>(),
  get: method(id).returns<PersonDetail>(),
  /** without a company, the email's domain decides */
  create: method(z.object({ name, ...person })).returns<PersonDetail>(),
  /** changes only the fields given */
  save: method(z.object({ id: z.string(), name: name.optional(), ...person })).returns<PersonDetail>(),
  delete: method(id).returns<void>(),
  merge: method(merge).returns<PersonDetail>(),
  /** at most one person is "me" */
  setMe: method(z.object({ id: z.string(), me: z.boolean().default(true) })).returns<void>(),
  /** groups of people who may be the same one */
  duplicates: method(noInput).returns<PersonItem[][]>(),
  /** remembers that these are different people */
  keepSeparate: method(z.object({ ids: z.array(z.string()).min(2).max(100) })).returns<void>(),

  companies: method(z.object(page)).returns<{ items: CompanyItem[]; total: number }>(),
  company: method(id).returns<CompanyItem>(),
  createCompany: method(z.object({ name, ...company })).returns<CompanyItem>(),
  saveCompany: method(z.object({ id: z.string(), name: name.optional(), ...company })).returns<CompanyItem>(),
  deleteCompany: method(id).returns<void>(),
  mergeCompanies: method(merge).returns<CompanyItem>(),
}, {} as { changed: null })
