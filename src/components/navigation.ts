/**
 * What the components use of the framework's router.
 *
 * Next.js and Payload 4 (which runs on other frameworks too) each have their own
 * hooks for it. A component that navigates is therefore written once, in a
 * `.base.tsx` file that takes the router as a prop, and has two thin versions:
 * `X.tsx` with the hooks of `next/navigation`, for Next.js, and
 * `X.payload4.tsx` with Payload 4's, which must not import Next.js.
 */
export type AdminRouter = {
  push: (url: string) => void
  replace: (url: string) => void
  refresh: () => void
}

export type RouterProps = { router: AdminRouter }
