import Constants from "expo-constants";

export function getPostHogConfig() {
  const token = (Constants.expoConfig?.extra?.posthogProjectToken as string | undefined)?.trim();
  const host = (Constants.expoConfig?.extra?.posthogHost as string | undefined)?.trim();

  if (token && host) return { token, host };

  if (__DEV__) {
    const missing = !token ? "POSTHOG_PROJECT_TOKEN" : "POSTHOG_HOST";
    console.error(`${missing} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${missing} is configured`);
  }
  return null;
}
