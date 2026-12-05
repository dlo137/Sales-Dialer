import { router, useIsFocused } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Animated, Keyboard, Modal, Platform, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PhoneRegistration } from "@/components/PhoneRegistration";
import { useAccount } from "@/lib/useAccount";
import { savePhone } from "@/services/callerId";
import { colors, radius, spacing } from "@/theme";

/**
 * First launch: a sheet over the home screen asks for the phone number. It's
 * required, so the sheet can't be dismissed; saving the number (on the phone
 * at once, on the server in the background) closes it and moves on to
 * verifying the caller ID, which can be skipped.
 *
 * It waits for the server first: a number already on the user's profile is
 * restored to the phone and the sheet never shows. Only when the server has
 * none (or can't be reached) does it ask.
 *
 * It shows whenever no number is registered and the home screen is in front,
 * so deleting the account or resetting the welcome step from Settings brings
 * it back as soon as the home tab is showing. Waiting for focus matters: iOS
 * can't present a modal from a tab that's off screen, and if it tries while
 * Settings is in front the sheet never appears.
 *
 * For the same reason the caller ID screen only opens once the sheet has
 * finished closing: pushing a screen over a modal that's still dismissing
 * leaves iOS's modal stuck, and it shows again on the way back home even
 * though the number is saved.
 */
export function PhoneRegistrationModal() {
  const { finishedWelcome, registrationChecked } = useAccount();
  const focused = useIsFocused();
  const lift = useKeyboardLift();
  // Set on Continue; the sheet's dismissal then opens the caller ID screen.
  const openCallerIdAfterClose = useRef(false);

  function openCallerId() {
    if (!openCallerIdAfterClose.current) return;
    openCallerIdAfterClose.current = false;
    router.push({ pathname: "/caller-id", params: { onboarding: "1" } });
  }

  return (
    <Modal
      visible={registrationChecked && !finishedWelcome && focused}
      animationType="slide"
      transparent
      statusBarTranslucent
      // Android back button: the number is required, so there's nothing to go back to.
      onRequestClose={() => {}}
      // iOS reports when the sheet is fully gone; Android's dialog closes at once.
      onDismiss={openCallerId}
    >
      <Animated.View style={s.backdrop}>
        <Animated.View style={[s.sheet, { transform: [{ translateY: lift }] }]}>
          <PhoneRegistration
            sheet
            title="Register your phone number"
            subtitle="Add the number you'll be dialing from. Leads will see it when you call."
            submitLabel="Continue"
            onSubmit={(e164) => {
              Keyboard.dismiss();
              openCallerIdAfterClose.current = true;
              // Registers the number synchronously, which hides this sheet.
              void savePhone(e164);
              if (Platform.OS !== "ios") openCallerId();
            }}
          />
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

/**
 * How far to raise the sheet so the keyboard sits right under its button,
 * moving with the keyboard's own animation. KeyboardAvoidingView doesn't do
 * this well inside a transparent modal: on iOS it jumps and overshoots by the
 * sheet's safe-area padding, and on Android (edge to edge) the window never
 * resizes, so the keyboard just covers the sheet.
 */
function useKeyboardLift(): Animated.Value {
  const insets = useSafeAreaInsets();
  const [lift] = useState(() => new Animated.Value(0));

  useEffect(() => {
    // iOS tells us before the keyboard moves, so the sheet can move with it.
    const ios = Platform.OS === "ios";
    const move = (to: number, duration?: number) =>
      Animated.timing(lift, { toValue: to, duration: duration || 200, useNativeDriver: true }).start();

    const show = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (e) =>
      // The sheet already pads for the home indicator, which the keyboard covers.
      move(-Math.max(0, e.endCoordinates.height - insets.bottom), e.duration),
    );
    const hide = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", (e) => move(0, e.duration));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [lift, insets.bottom]);

  return lift;
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingHorizontal: spacing.xl,
  },
});
