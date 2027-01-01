import type { Config } from 'payload'

type ConfigWithSlugs = Pick<Config, 'custom'> | undefined

export function pluralize(name: string): string {
  return name.endsWith('s') ? name : name + 's'
}

export function usesPlural(config: ConfigWithSlugs): boolean {
  return config?.custom?.betterAuth?.usePlural !== false
}

/** The generator knows plugin modelName overrides as well as the site's naming convention. */
export function collectionSlug(config: ConfigWithSlugs, model: string): string {
  return config?.custom?.betterAuth?.collectionSlugs?.[model] ?? (usesPlural(config) ? pluralize(model) : model)
}
