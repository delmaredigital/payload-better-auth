import '@testing-library/jest-dom/vitest'
import { afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'

// The real module loads all of @payloadcms/ui, with its CSS, to tell the majors
// apart. tests/components/payloadMajor.test.ts checks it against that package.
vi.mock('../../src/components/payloadMajor.js', () => ({ isPayload4: process.env.PAYLOAD_MAJOR === '4' }))

afterEach(() => {
  cleanup()
})
