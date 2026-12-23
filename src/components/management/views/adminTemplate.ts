import type { ComponentType, ReactNode } from 'react'
import type { AdminViewProps, Locale, VisibleEntities } from 'payload'

type Request = AdminViewProps['initPageResult']['req']

/** What the views pass to Payload's admin template, which lives in a different package on each major. */
export type AdminTemplate = ComponentType<
  Pick<Request, 'i18n' | 'payload'> & {
    children?: ReactNode
    locale?: Locale
    params?: Awaited<AdminViewProps['params']>
    permissions: AdminViewProps['initPageResult']['permissions']
    searchParams?: Awaited<AdminViewProps['searchParams']>
    user?: NonNullable<Request['user']>
    visibleEntities: VisibleEntities
  }
>
