import Constants from "expo-constants";
import PostHog from "posthog-react-native";

const rawProjectToken = Constants.expoConfig?.extra?.posthogProjectToken as string | undefined;
const projectToken = rawProjectToken?.trim() || undefined;
const rawHost = Constants.expoConfig?.extra?.posthogHost as string | undefined;
const host = rawHost?.trim() || undefined;
const missingVariable = !projectToken
  ? "POSTHOG_PROJECT_TOKEN"
  : !host
    ? "POSTHOG_HOST"
    : undefined;

if (missingVariable && __DEV__) {
  console.error(
    `${missingVariable} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${missingVariable} is configured`,
  );
}

/** Shared PostHog client for the Expo app, or null until configured. */
export const posthog: PostHog | null = projectToken && host
  ? new PostHog(projectToken, {
      host,
      captureAppLifecycleEvents: true,
      logs: {
        serviceName: "auto-dialer",
        environment: __DEV__ ? "development" : "production",
        serviceVersion: Constants.expoConfig?.version,
      },
      errorTracking: {
        autocapture: {
          uncaughtExceptions: true,
          unhandledRejections: true,
        },
      },
    })
  : null;

if (posthog && __DEV__) {
  posthog.debug(true);
}
