import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, type } from "@/theme";

/** Height the number row always keeps, so the pad never shifts as you type. */
export const NUMBER_ROW_HEIGHT = 52;
/** Height of the prompt line above it. */
export const PROMPT_HEIGHT = 22;

/**
 * The prompt, the number as it's typed, and backspace.
 *
 * Backspace sits absolutely at the row's right edge so the number stays truly
 * centred, and stays in the layout (just invisible) while there's nothing to
 * delete.
 */
export function NumberDisplay({
  shown,
  prompt,
  promptTone,
  canDelete,
  fontSize = 36,
  onBackspace,
  onClear,
  onPaste,
}: {
  /** The number, already formatted. Empty for nothing entered. */
  shown: string;
  prompt: string;
  promptTone: "muted" | "live";
  canDelete: boolean;
  fontSize?: number;
  onBackspace: () => void;
  onClear: () => void;
  onPaste: () => void;
}) {
  return (
    <View>
      <Text
        style={[s.prompt, promptTone === "live" && { color: colors.success, fontWeight: "600" }]}
        numberOfLines={1}
      >
        {prompt}
      </Text>

      <View style={s.row}>
        {/* Hold the number to paste one copied elsewhere. */}
        <Pressable
          onLongPress={onPaste}
          style={s.numberHit}
          accessibilityRole="text"
          accessibilityLabel={shown ? `Number: ${shown}` : "No number entered"}
          accessibilityHint="Long press to paste a number"
        >
          <Text
            style={[s.number, { fontSize }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.45}
            allowFontScaling={false}
          >
            {shown}
          </Text>
        </Pressable>

        <Pressable
          onPress={onBackspace}
          onLongPress={onClear}
          disabled={!canDelete}
          // 32pt circle, 44pt to touch.
          hitSlop={6}
          style={[s.backspace, !canDelete && { opacity: 0 }]}
          accessibilityRole="button"
          accessibilityLabel="Delete digit"
          accessibilityHint="Long press to clear the number"
          accessibilityElementsHidden={!canDelete}
          importantForAccessibility={canDelete ? "auto" : "no-hide-descendants"}
        >
          <Ionicons name="backspace-outline" size={17} color={colors.text} />
        </Pressable>
      </View>
    </View>
  );
}

const BACKSPACE = 32;

const s = StyleSheet.create({
  prompt: {
    height: PROMPT_HEIGHT,
    fontSize: 15,
    color: colors.textMuted,
    textAlign: "center",
  },
  row: { height: NUMBER_ROW_HEIGHT, justifyContent: "center" },
  // Inset by the backspace's width on both sides, so long numbers shrink
  // before they reach it and short ones stay centred on the screen.
  numberHit: { marginHorizontal: BACKSPACE + 8, justifyContent: "center", height: "100%" },
  number: { color: colors.text, fontWeight: "800", textAlign: "center", ...type.tabular },
  backspace: {
    position: "absolute",
    right: 0,
    top: (NUMBER_ROW_HEIGHT - BACKSPACE) / 2,
    width: BACKSPACE,
    height: BACKSPACE,
    borderRadius: BACKSPACE / 2,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.bubbleAccentDim,
    backgroundColor: colors.keyGhostFill,
  },
});
