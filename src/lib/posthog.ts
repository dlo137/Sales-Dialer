import Constants from 'expo-constants'
import PostHog from 'posthog-react-native'

const rawProjectToken = Constants.expoConfig?.extra?.posthogProjectToken as string | undefined
const projectToken = rawProjectToken?.trim() || undefined
const rawHost = Constants.expoConfig?.extra?.posthogHost as string | undefined
const host = rawHost?.trim() || undefined

if (__DEV__ && !projectToken) {
  console.error(
    'POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured',
  )
}

if (__DEV__ && !host) {
  console.error(
    'POSTHOG_HOST variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_HOST is configured',
  )
}

export const posthog: PostHog | null =
  projectToken && host
    ? new PostHog(projectToken, {
        host,
        captureAppLifecycleEvents: true,
        logs: {
          serviceName: 'sales-dialer',
          environment: __DEV__ ? 'development' : 'production',
          serviceVersion: Constants.expoConfig?.version,
        },
        errorTracking: {
          autocapture: {
            uncaughtExceptions: true,
            unhandledRejections: true,
          },
        },
      })
    : null

if (posthog && __DEV__) {
  posthog.debug(true)
}

/**
 * Dedicated emitter for the small set of application workflow logs exported to PostHog.
 * Existing console and diagnostic logs intentionally remain local.
 */
export const posthogLog = {
  info: (message: string, attributes: Record<string, string | number | boolean>) => {
    posthog?.logger.info(message, attributes)
  },
}
