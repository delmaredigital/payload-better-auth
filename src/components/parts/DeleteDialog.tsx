'use client'

import { ConfirmationModal, useModal } from '@payloadcms/ui'
import { useId, useState } from 'react'

/**
 * Payload's own confirmation dialog, for deleting one thing of a list by its name.
 * Render `dialog`, and call `ask` with the item.
 */
export function useDeleteDialog<T extends { name?: string | null }>({ fallbackName, body, onDelete }: {
  /** What to call an item without a name. */
  fallbackName: string
  /** What stops working. */
  body: string
  onDelete: (item: T) => Promise<void>
}) {
  const slug = `better-auth-delete-${useId()}`
  const { openModal } = useModal()
  const [item, setItem] = useState<T | null>(null)

  return {
    ask: (next: T) => {
      setItem(next)
      openModal(slug)
    },
    dialog: (
      <ConfirmationModal
        modalSlug={slug}
        heading={`Delete ${item?.name ? `"${item.name}"` : fallbackName}?`}
        body={body}
        confirmLabel="Delete"
        confirmingLabel="Deleting..."
        onConfirm={async () => {
          if (item) await onDelete(item)
        }}
      />
    ),
  }
}
