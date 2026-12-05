import { posthog } from "@/config/posthog";

type LogAttributes = Record<string, string | number | boolean>;

/**
 * Dedicated PostHog log exporter. Only purpose-written operational records
 * added by this integration call this logger; existing console output stays local.
 */
export const posthogLogger = {
  info(message: string, attributes: LogAttributes): void {
    posthog?.logger.info(message, attributes);
  },
  error(message: string, attributes: LogAttributes): void {
    posthog?.logger.error(message, attributes);
  },
};
