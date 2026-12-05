import type { PropsWithChildren } from "react";
import PostHog, { PostHogProvider } from "posthog-react-native";
import { setAnalyticsClient } from "./analytics";
import { getPostHogConfig } from "./posthogConfig";

// Expo's static web export renders in Node, where there is no window to send
// events from; the browser picks the client up when the bundle loads there.
const config = typeof window !== "undefined" ? getPostHogConfig() : null;

export const posthog = config
  ? new PostHog(config.token, {
      host: config.host,
      captureAppLifecycleEvents: true,
      errorTracking: {
        autocapture: { uncaughtExceptions: true, unhandledRejections: true, console: false },
      },
    })
  : null;

setAnalyticsClient(posthog);

export function PostHogRoot({ children }: PropsWithChildren) {
  if (!posthog) return children;

  return (
    <PostHogProvider
      client={posthog}
      autocapture={{ captureScreens: false, captureTouches: true, propsToCapture: ["testID"] }}
    >
      {children}
    </PostHogProvider>
  );
}

export function captureScreen(screen: string) {
  posthog?.screen(screen);
}
