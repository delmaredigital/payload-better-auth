import { is, sql } from 'drizzle-orm'
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core'
import { SQLiteTable, getTableConfig as getSQLiteTable } from 'drizzle-orm/sqlite-core'
import { tableOf } from './deleteUser.js'
import type { BasePayload, CollectionSlug, Where } from 'payload'

export type Clause = { field: string; operator: string; value: unknown; connector?: string; mode?: string }

const directOperators = {
  eq: 'equals', ne: 'not_equals', gt: 'greater_than', gte: 'greater_than_equal',
  lt: 'less_than', lte: 'less_than_equal', in: 'in', not_in: 'not_in',
} as const
const substrings = new Set(['starts_with', 'ends_with', 'contains'])

export function assertKnownOperator(operator: string): void {
  if (!Object.hasOwn(directOperators, operator) && !substrings.has(operator)) {
    throw new Error(`[payload-adapter] Unsupported where operator '${operator}'`)
  }
}

function direct({ field, operator, value }: Clause): Where {
  return { [field]: { [directOperators[operator as keyof typeof directOperators]]: value } }
}

function textMatch({ operator, value, mode }: Clause): ((text: string) => boolean) | undefined {
  if (!substrings.has(operator)) {
    if (mode !== 'insensitive' || !['eq', 'ne', 'in', 'not_in'].includes(operator)) return
    if (typeof value !== 'string' && (!Array.isArray(value) || value.every(v => typeof v !== 'string'))) return
  }
  const fold = (text: string) => mode === 'insensitive' ? text.toLowerCase() : text
  if ((operator === 'in' || operator === 'not_in') && Array.isArray(value) && value.every(v => typeof v === 'string')) {
    const values = new Set(value.map(fold))
    return text => values.has(fold(text)) !== (operator === 'not_in')
  }
  if (typeof value === 'string') {
    const term = fold(value)
    switch (operator) {
      case 'eq': return text => fold(text) === term
      case 'ne': return text => fold(text) !== term
      case 'starts_with': return text => fold(text).startsWith(term)
      case 'ends_with': return text => fold(text).endsWith(term)
      case 'contains': return text => fold(text).includes(term)
    }
  }
  throw new Error(`[payload-adapter] Cannot translate '${operator}' with mode '${mode ?? 'sensitive'}' and this value`)
}

/** Use database expressions inside Payload's IN predicate so sorting, hooks and bulk operations keep the same filter. */
function substringWhere(payload: BasePayload, collection: CollectionSlug, { field, operator, value, mode }: Clause): Where | undefined {
  if (!substrings.has(operator) || mode === 'insensitive' || typeof value !== 'string' || value.includes('\0')) return
  // In limited-parameter mode Payload accepts only literal IDs in this list.
  if ('limitedBoundParameters' in payload.db && payload.db.limitedBoundParameters) return
  const collectionConfig = payload.collections?.[collection]?.config
  // Operation hooks may clone the filter. Drizzle expressions cannot be cloned.
  if (collectionConfig?.hooks?.beforeOperation?.length || collectionConfig?.hooks?.afterOperation?.length) return
  const stored = collectionConfig?.flattenedFields?.find(f => f.name === field)
  if (!stored || !['text', 'email', 'textarea'].includes(stored.type) ||
      ('hasMany' in stored && stored.hasMany) || ('virtual' in stored && stored.virtual)) return

  if (payload.db.name === 'mongoose') {
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = operator === 'starts_with' ? '^' + literal :
      operator === 'ends_with' ? literal + '(?![\\s\\S])' : literal
    return { [field]: { in: [new RegExp(pattern)] } }
  }
  if (!['@payloadcms/db-postgres', '@payloadcms/db-vercel-postgres', '@payloadcms/db-sqlite',
    '@payloadcms/db-d1-sqlite'].includes(payload.db.packageName)) return
  const locale = stored.localized && payload.config.localization ? payload.config.localization.defaultLocale : undefined
  const table = tableOf(payload, collection, !!locale)
  const id = locale ? table?._parentID : table?.id
  if (!id || !table?.[field] || (locale && !table._locale)) return
  const config = is(table, PgTable) ? getTableConfig(table) : is(table, SQLiteTable) ? getSQLiteTable(table) : undefined
  if (!config) return
  const name = 'schema' in config && config.schema
    ? sql`${sql.identifier(config.schema)}.${sql.identifier(config.name)}` : sql.identifier(config.name)
  const column = sql.identifier(table[field].name)
  const sqlite = is(table, SQLiteTable)
  const position = sqlite ? sql`instr(${column}, ${value})` : sql`strpos(${column} collate "C", ${value})`
  let match
  if (!value) match = sql`${column} is not null`
  else if (operator === 'starts_with') match = sql`${position} = 1`
  else if (operator === 'contains') match = sql`${position} > 0`
  else match = sqlite
    ? sql`substr(cast(${column} as blob), -length(cast(${value} as blob))) = cast(${value} as blob)`
    : sql`right(${column}, length(${value})) collate "C" = ${value}`
  if (locale) match = sql`${match} and ${sql.identifier(table._locale.name)} = ${locale}`
  // A single subquery keeps the number of bound parameters independent of the table size.
  const ids = sql`select ${sql.identifier(id.name)} from ${name} where ${match}`
  return { id: { in: [ids] } }
}

/** Match literal stored values first. The final mutation still checks the field in the database. */
async function literalWhere(
  payload: BasePayload, collection: CollectionSlug, clause: Clause, matches: (text: string) => boolean,
  req?: { transactionID: string | number },
): Promise<Where> {
  const { field, value, operator, mode } = clause
  const byID = 'limitedBoundParameters' in payload.db && payload.db.limitedBoundParameters === true
  const include = new Set<string | number>()
  // A simple, case-sensitive substring can only narrow the candidates. Wildcards,
  // tokenized phrases and case folding vary across Payload databases.
  // D1's 50-byte LIKE pattern includes the two surrounding wildcards.
  const narrow = mode !== 'insensitive' && typeof value === 'string' && /^[a-z0-9]+$/i.test(value) &&
    (!byID || value.length <= 48)
  const locale = payload.config?.localization ? payload.config.localization.defaultLocale : undefined
  const localized = locale && payload.collections?.[collection]?.config.flattenedFields?.some(f => f.name === field && f.localized)
  for (let page = 1; ; page++) {
    // Compare the stored field. Local API afterRead hooks may redact or format it.
    const result = await payload.db.find<Record<string, unknown> & { id: string | number }>({
      req, collection, page, limit: 256, sort: 'id', pagination: true,
      locale,
      select: { [field]: true, ...(byID && { id: true }) }, where: narrow ? { [field]: { contains: value } } : {},
    })
    for (const row of result.docs) {
      const raw = row[field]
      const stored: unknown = localized && raw && typeof raw === 'object' ? Reflect.get(raw, locale) : raw
      if (stored == null) continue
      if (typeof stored !== 'string') throw new Error(`[payload-adapter] '${operator}' requires text in '${field}'`)
      if (matches(stored)) include.add(byID ? row.id : stored)
    }
    // Each value uses a SQL bind parameter. Refuse an oversized predicate
    // before sending any part of a mutation to the database.
    if ((!byID && payload.db.name === 'sqlite' && include.size > 32_766) ||
        (payload.db.name === 'postgres' && include.size > 65_535)) {
      throw new RangeError(`[payload-adapter] Too many distinct values match '${operator}' on '${field}' for one SQL statement`)
    }
    if (!result.hasNextPage) break
  }
  const alternatives: Where[] = []
  if (include.size) {
    const filter = { [byID ? 'id' : field]: { in: [...include] } }
    alternatives.push(byID && narrow ? { and: [filter, { [field]: { contains: value } }] } : filter)
  }
  if (operator === 'ne') alternatives.push({ [field]: { exists: false } })
  if (alternatives.length > 1) return { or: alternatives }
  return alternatives[0] ?? { id: { exists: false } }
}

export async function payloadWhere(
  payload: BasePayload, collection: CollectionSlug, clauses: Clause[] | undefined,
  local: <T>(read: (req?: { transactionID: string | number }) => Promise<T>) => Promise<T>,
  operation?: 'findMany' | 'count',
): Promise<Where> {
  if (!clauses?.length) return {}
  const all: Where[] = []
  const any: Where[] = []
  for (const clause of clauses) {
    assertKnownOperator(clause.operator)
    let condition: Where
    // Admin search relies on Payload's case-insensitive contains for its page and total. Writes need an exact predicate.
    if (operation && clause.operator === 'contains' && clause.mode !== 'insensitive') {
      condition = { [clause.field]: { contains: clause.value } }
    } else {
      const matches = textMatch(clause)
      condition = matches
        ? substringWhere(payload, collection, clause) ?? await local(req => literalWhere(payload, collection, clause, matches, req))
        : direct(clause)
    }
    if (clauses.length === 1) return condition
    if (clause.connector === 'OR') any.push(condition)
    else all.push(condition)
  }
  if (!all.length) return { or: any }
  // Payload 3 reads only the last of sibling AND and OR keys.
  if (any.length) all.push({ or: any })
  return { and: all }
}
