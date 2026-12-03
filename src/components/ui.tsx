import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { LeadPriority } from "@/lib/dialing/priority";
import {
  colors,
  priorityColor,
  radius,
  spacing,
  statusColor,
  STATUS_LABELS,
  temperatureColor,
  type,
} from "@/theme";

/** The small set of primitives this app needs, kept in one place. */

/* ------------------------------------------------------------------ Text -- */

export function Title({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[s.title, style]}>{children}</Text>;
}

export function Body({
  children,
  muted,
  faint,
  style,
  numberOfLines,
}: {
  children: ReactNode;
  muted?: boolean;
  faint?: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[s.body, muted && { color: colors.textMuted }, faint && { color: colors.textFaint }, style]}
    >
      {children}
    </Text>
  );
}

export function Label({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[s.label, style]}>{children}</Text>;
}

/* ---------------------------------------------------------------- Button -- */

type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger" | "success" | "accent";
type ButtonSize = "sm" | "md" | "lg" | "xl" | "pill";

export function Button({
  label,
  onPress,
  variant = "primary",
  size = "md",
  icon,
  disabled,
  loading,
  style,
  fullWidth,
  glow,
}: {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: keyof typeof Ionicons.glyphMap;
  disabled?: boolean;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  fullWidth?: boolean;
  /**
   * A fully rounded pill with a soft accent glow, as on the dial pad and the
   * empty states. Off by default, so no existing button changes.
   */
  glow?: boolean;
}) {
  const v = buttonVariants[variant];
  const sz = buttonSizes[size];
  const isDisabled = disabled || loading;
  const glowing = glow && !isDisabled;

  const button = (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        s.button,
        { backgroundColor: v.bg, borderColor: v.border, height: sz.height, paddingHorizontal: sz.px },
        fullWidth && { alignSelf: "stretch" },
        glow && { borderRadius: sz.height / 2 },
        glowing && Platform.OS === "ios" && s.buttonGlowIos,
        pressed && !isDisabled && { opacity: 0.75 },
        isDisabled && { opacity: 0.4 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={v.fg} />
      ) : icon ? (
        <Ionicons name={icon} size={sz.icon} color={v.fg} />
      ) : null}
      <Text style={[s.buttonLabel, glow && { fontWeight: "700" }, { color: v.fg, fontSize: sz.font }]}>
        {label}
      </Text>
    </Pressable>
  );

  if (!glowing || Platform.OS !== "android") return button;

  // Android shadows can't be coloured, so a translucent ring stands in.
  return (
    <View style={fullWidth && { alignSelf: "stretch" }}>
      <View pointerEvents="none" style={[s.buttonGlowAndroid, { borderRadius: sz.height }]} />
      {button}
    </View>
  );
}

const buttonVariants: Record<ButtonVariant, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.primary, fg: colors.onPrimary, border: "transparent" },
  secondary: { bg: colors.surfaceRaised, fg: colors.text, border: colors.border },
  outline: { bg: "transparent", fg: colors.text, border: colors.borderStrong },
  ghost: { bg: "transparent", fg: colors.textMuted, border: "transparent" },
  danger: { bg: colors.danger, fg: "#FFFFFF", border: "transparent" },
  success: { bg: colors.success, fg: "#08120C", border: "transparent" },
  accent: { bg: colors.bubbleAccent, fg: colors.onAccent, border: "transparent" },
};

const buttonSizes: Record<ButtonSize, { height: number; px: number; font: number; icon: number }> = {
  sm: { height: 34, px: 12, font: 13, icon: 15 },
  md: { height: 44, px: 16, font: 15, icon: 18 },
  lg: { height: 52, px: 20, font: 16, icon: 20 },
  xl: { height: 68, px: 24, font: 20, icon: 26 },
  pill: { height: 48, px: 24, font: 18, icon: 20 },
};

/* ------------------------------------------------------------------ Card -- */

export function Card({
  children,
  style,
  onPress,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}) {
  if (onPress) {
    return (
      <Pressable onPress={onPress} style={({ pressed }) => [s.card, pressed && { opacity: 0.7 }, style]}>
        {children}
      </Pressable>
    );
  }
  return <View style={[s.card, style]}>{children}</View>;
}

/* ----------------------------------------------------------------- Badge -- */

export function Badge({
  label,
  fg = colors.textMuted,
  bg = colors.surfaceMuted,
  icon,
}: {
  label: string;
  fg?: string;
  bg?: string;
  icon?: keyof typeof Ionicons.glyphMap;
}) {
  return (
    <View style={[s.badge, { backgroundColor: bg }]}>
      {icon ? <Ionicons name={icon} size={11} color={fg} /> : null}
      <Text style={[s.badgeText, { color: fg }]}>{label}</Text>
    </View>
  );
}

export function StatusBadge({ status, isDnc }: { status: string; isDnc?: boolean }) {
  const key = isDnc ? "dnc" : status;
  const c = statusColor[key] ?? statusColor.new;
  return <Badge label={STATUS_LABELS[key] ?? key} fg={c.fg} bg={c.bg} />;
}

export function TemperatureDot({ temperature, size = 8 }: { temperature: string; size?: number }) {
  if (temperature === "unclassified") return null;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: temperatureColor[temperature] ?? colors.textFaint,
      }}
    />
  );
}

/**
 * Where a lead sits in the calling order.
 *
 * Tier and estimate together: the tier is what a caller acts on, the
 * estimated pickup chance is what makes two leads in the same tier comparable —
 * and what makes an order that looks odd checkable rather than mysterious.
 */
export function PriorityBadge({ priority }: { priority: LeadPriority }) {
  const c = priorityColor[priority.tier] ?? priorityColor.neutral;
  return (
    <Badge
      label={
        priority.tier === "excluded"
          ? priority.tierLabel
          : `${priority.tierLabel} · ${priority.score}%`
      }
      fg={c.fg}
      bg={c.bg}
    />
  );
}

/** Attempt counter — turns red once the lead has used its allowance. */
export function AttemptBadge({ count, max }: { count: number; max: number }) {
  const exhausted = count >= max;
  const fg = exhausted ? colors.danger : count > 0 ? colors.warning : colors.textMuted;
  const bg = exhausted ? colors.dangerSoft : count > 0 ? colors.warningSoft : colors.surfaceMuted;
  return <Badge label={`${count}/${max}`} fg={fg} bg={bg} />;
}

/* ----------------------------------------------------------------- Input -- */

export function Input({ style, ...props }: TextInputProps) {
  return (
    <TextInput
      placeholderTextColor={colors.textFaint}
      style={[s.input, style]}
      {...props}
    />
  );
}

/* ------------------------------------------------------------------ Stat -- */

export function Stat({
  label,
  value,
  tone,
  style,
}: {
  label: string;
  value: string | number;
  tone?: "success" | "warning" | "danger" | "primary";
  style?: StyleProp<ViewStyle>;
}) {
  const toneColor =
    tone === "success"
      ? colors.success
      : tone === "warning"
        ? colors.warning
        : tone === "danger"
          ? colors.danger
          : tone === "primary"
            ? colors.primary
            : colors.text;

  return (
    <View style={[s.stat, style]}>
      <Text style={s.statLabel}>{label.toUpperCase()}</Text>
      <Text style={[s.statValue, { color: toneColor }]}>{value}</Text>
    </View>
  );
}

/* ------------------------------------------------------------ EmptyState -- */

// Lives in its own file for its animation and SVG; re-exported so imports don't change.
export { EmptyState } from "./EmptyState";
export { GlowCard } from "./GlowCard";

/* -------------------------------------------------------------- Progress -- */

export function ProgressBar({ value, style }: { value: number; style?: StyleProp<ViewStyle> }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <View style={[s.progressTrack, style]}>
      <View style={[s.progressFill, { width: `${clamped}%` }]} />
    </View>
  );
}

export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  return <View style={[s.divider, style]} />;
}

/* --------------------------------------------------------------- Section -- */

export function SectionHeader({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <View style={s.sectionHeader}>
      <Text style={s.sectionTitle}>{children}</Text>
      {right}
    </View>
  );
}

const s = StyleSheet.create({
  title: { color: colors.text, fontSize: 20, fontWeight: "700", letterSpacing: -0.3 },
  body: { color: colors.text, fontSize: 15 },
  label: {
    color: colors.textFaint,
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },

  button: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  buttonLabel: { fontWeight: "600" },
  buttonGlowIos: {
    shadowColor: colors.bubbleAccent,
    shadowOpacity: 0.4,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 0 },
  },
  buttonGlowAndroid: {
    position: "absolute",
    top: -5,
    bottom: -5,
    left: -5,
    right: -5,
    backgroundColor: colors.bubbleGlowAndroid,
  },

  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },

  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    alignSelf: "flex-start",
  },
  badgeText: { fontSize: 11, fontWeight: "600" },

  input: {
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
  },

  stat: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  statLabel: { color: colors.textFaint, fontSize: 10, fontWeight: "600", letterSpacing: 0.5 },
  statValue: { fontSize: 20, fontWeight: "700", marginTop: 2, ...type.tabular },


  progressTrack: {
    height: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted,
    overflow: "hidden",
  },
  progressFill: { height: "100%", borderRadius: radius.pill, backgroundColor: colors.primary },

  divider: { height: 1, backgroundColor: colors.border },

  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  sectionTitle: { color: colors.text, fontSize: 15, fontWeight: "700" },
});
