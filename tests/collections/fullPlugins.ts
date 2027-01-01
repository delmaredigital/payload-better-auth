import { apiKey } from '@better-auth/api-key'
import { oauthProvider } from '@better-auth/oauth-provider'
import { passkey } from '@better-auth/passkey'
import {
  admin,
  anonymous,
  bearer,
  emailOTP,
  genericOAuth,
  jwt,
  magicLink,
  multiSession,
  oneTap,
  oneTimeToken,
  openAPI,
  organization,
  phoneNumber,
  twoFactor,
  username,
} from 'better-auth/plugins'

// Same plugins and options as generated-types. Each config gets fresh plugin instances.
export const fullPlugins = () => [
  username(),
  admin(),
  apiKey(),
  passkey(),
  bearer(),
  emailOTP({ sendVerificationOTP: async () => {} }),
  magicLink({ sendMagicLink: async () => {} }),
  phoneNumber({ sendOTP: async () => {} }),
  oneTap(),
  anonymous(),
  multiSession(),
  oneTimeToken(),
  oauthProvider({ loginPage: '', consentPage: '' }),
  genericOAuth({
    config: [{ providerId: 'generic', clientId: 'generic', clientSecret: 'generic' }],
  }),
  openAPI(),
  organization({ teams: { enabled: true } }),
  jwt(),
  twoFactor(),
]
