import { View } from "react-native";
import { useFocusCount } from "@/components/FadeIn";
import { QuickDial } from "@/components/QuickDial";
import { spacing } from "@/theme";

/**
 * The Dial tab: call a number that isn't in any list.
 *
 * Named keypad rather than dial so it can't be confused with /dial/[sessionId],
 * the screen that works through a list. Not a scroll view: the pad is sized to
 * fit the screen, and a keypad that scrolls under your thumb is hard to use.
 */
export default function KeypadScreen() {
  // Replays the pad's fade-in every time the tab is opened.
  const focusCount = useFocusCount();
  return (
    <View style={{ flex: 1, paddingTop: spacing.sm, paddingBottom: spacing.lg }}>
      <QuickDial entranceKey={focusCount} />
    </View>
  );
}
