import { deviceProvider } from "./device";
import { isTwilioNativeAvailable, twilioProvider } from "./twilio";
import type { CallProvider } from "./types";

export type {
  CallProvider,
  CallStatusUpdate,
  PlacedCall,
  PreflightResult,
  StatusSink,
} from "./types";
export { isTwilioNativeAvailable } from "./twilio";

/**
 * Which provider carries the call.
 *
 * Chosen by what the binary can actually do, not by configuration: a build
 * with the Twilio native module calls through Twilio, and everything else —
 * Expo Go, the simulator, web — keeps the `tel:` hand-off it has always had.
 * That is what lets one codebase run in both places without a flag to forget
 * to set.
 *
 * Not cached: it is two cheap property reads, and re-checking each time means
 * a reload in Expo Go cannot leave a stale Twilio provider behind.
 */
export function getCallProvider(): CallProvider {
  return isTwilioNativeAvailable() ? twilioProvider : deviceProvider;
}
