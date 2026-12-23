import type { ComponentProps } from 'react'
import type { Banner, Button } from '@payloadcms/ui'
import { isPayload4 } from './payloadMajor.js'

/**
 * How the plugin's admin components look, on each Payload major.
 *
 * Payload 4 retired the `--theme-*` colors, `--base`, `--style-radius-*` and the
 * font-size variables in favor of semantic `--color-*`, `--radius-*` and
 * `--text-*` tokens. A variable that does not exist fails silently in the
 * browser, so every inline style in `src/components` goes through this module:
 * Payload 3's variable first, Payload 4's second.
 *
 * Both majors redefine their colors for dark mode, so the components follow the
 * admin's theme without any extra work. A number in brackets is the shade that
 * Payload 3 uses; Payload 4 has one color for all of them.
 */
const css = (payload3: string, payload4: string) => `var(--${isPayload4 ? payload4 : payload3})`

export const color = {
  /** Page background behind the auth card. */
  bg: css('theme-bg', 'color-bg'),
  /** Cards and panels that sit on the page background. */
  surface: css('theme-elevation-50', 'color-bg-secondary'),
  /** Chips, code blocks and neutral buttons inside a card. */
  surfaceRaised: {
    100: css('theme-elevation-100', 'color-bg-tertiary'),
    150: css('theme-elevation-150', 'color-bg-tertiary'),
    200: css('theme-elevation-200', 'color-bg-tertiary'),
  },
  /** Neutral button that is switched on (e.g. a selected permission). */
  surfaceSelected: css('theme-elevation-300', 'color-bg-selected'),
  /** Primary button background, and the text that sits on it. */
  inverse: css('theme-elevation-800', 'color-bg-inverse'),
  inverseSelected: css('theme-elevation-700', 'color-bg-inverse'),
  onInverse: css('theme-elevation-50', 'color-text-oninverse'),

  text: css('theme-text', 'color-text'),
  textStrong: css('theme-elevation-800', 'color-text'),
  textMuted: {
    600: css('theme-elevation-600', 'color-text-secondary'),
    700: css('theme-elevation-700', 'color-text-secondary'),
  },
  border: {
    100: css('theme-elevation-100', 'color-border'),
    150: css('theme-elevation-150', 'color-border'),
    200: css('theme-elevation-200', 'color-border'),
    300: css('theme-elevation-300', 'color-border'),
  },
  /** Borders inside Payload's own document fields. */
  borderField: css('theme-border-color', 'color-border'),

  inputBg: css('theme-input-bg', 'field-color-bg'),
  inputBorder: css('theme-elevation-150', 'field-color-border'),
  inputBorderField: css('theme-border-color', 'field-color-border'),

  danger: css('theme-error-500', 'color-text-danger'),
  dangerBg: css('theme-error-50', 'color-bg-danger-tertiary'),
  dangerBorder: css('theme-error-200', 'color-border-danger'),
  dangerBorderStrong: css('theme-error-300', 'color-border-danger'),
  success: css('theme-success-500', 'color-text-success'),
  successStrong: css('theme-success-700', 'color-text-success'),
  successBg: css('theme-success-50', 'color-bg-success-tertiary'),
  successBgStrong: css('theme-success-100', 'color-bg-success-tertiary'),
  successBorder: css('theme-success-200', 'color-border-success'),
  warning: css('theme-warning-500', 'color-text-warning'),
} as const

export const radius = {
  /** Inputs, buttons, chips. Matches Payload's own fields and buttons. */
  small: css('style-radius-s', 'radius-medium'),
  /** Cards and panels. */
  medium: css('style-radius-m', 'radius-large'),
} as const

export const font = {
  small: css('font-size-small', 'text-body-medium-font-size'),
  base: css('font-size-base', 'text-body-large-font-size'),
  body: css('base-body-size', 'text-body-large-font-size'),
  h4: css('font-size-h4', 'text-heading-medium-font-size'),
  h3: css('font-size-h3', 'text-heading-large-font-size'),
  h2: css('font-size-h2', 'text-heading-xl-font-size'),
} as const

/**
 * Spacing in multiples of Payload 3's 20px `--base` unit, which the components
 * were laid out with. Payload 4 has no 20px step (its spacers go 16px → 24px),
 * so there the unit is written out rather than rounded to the nearest spacer.
 */
export function space(multiplier: number = 1): string {
  const base = isPayload4 ? '1.25rem' : 'var(--base)'
  return multiplier === 1 ? base : `calc(${base} * ${multiplier})`
}

/** The props of Payload's own components that were renamed in Payload 4. */
export const buttonSmall = (isPayload4 ? 'medium' : 'small') as ComponentProps<typeof Button>['size']
export const buttonDanger = (isPayload4 ? 'destructive' : 'error') as ComponentProps<typeof Button>['buttonStyle']
export const bannerDanger = (isPayload4 ? 'danger' : 'error') as ComponentProps<typeof Banner>['type']
export const bannerInfo = (isPayload4 ? 'default' : 'info') as ComponentProps<typeof Banner>['type']
