/**
 * '@delmaredigital/payload-better-auth/components' for Payload 4.
 *
 * The plugin injects these on Payload 4. The same components, navigating with
 * Payload 4's own router, so they also work without Next.js.
 */

export { LogoutButton } from '../../components/LogoutButton.payload4.js'
export {
  useAuthMountPath,
  useAuthClientBaseURL,
  DEFAULT_AUTH_BASE_PATH,
} from '../../components/useAuthMountPath.js'
export type { BeforeLoginProps } from '../../components/BeforeLogin.payload4.js'
export { BeforeLogin } from '../../components/BeforeLogin.payload4.js'
export type { LoginViewProps } from '../../components/LoginView.payload4.js'
export { LoginView } from '../../components/LoginView.payload4.js'

// Password reset components
export type { ForgotPasswordViewProps } from '../../components/auth/ForgotPasswordView.js'
export { ForgotPasswordView } from '../../components/auth/ForgotPasswordView.js'
export type { ResetPasswordViewProps } from '../../components/auth/ResetPasswordView.payload4.js'
export { ResetPasswordView } from '../../components/auth/ResetPasswordView.payload4.js'

// Two-factor authentication components
export type { TwoFactorSetupViewProps } from '../../components/twoFactor/TwoFactorSetupView.js'
export { TwoFactorSetupView } from '../../components/twoFactor/TwoFactorSetupView.js'
export type { TwoFactorVerifyViewProps } from '../../components/twoFactor/TwoFactorVerifyView.payload4.js'
export { TwoFactorVerifyView } from '../../components/twoFactor/TwoFactorVerifyView.payload4.js'

// Management UI field wrappers (for Payload ui fields)
export { TwoFactorField } from '../../components/management/fields/TwoFactorField.payload4.js'

// Passkey components moved to '@delmaredigital/payload-better-auth/components/passkey'
// API key components moved to '@delmaredigital/payload-better-auth/components/api-key'
