import type { TextStyle } from "react-native";

/**
 * One dark theme, tuned for a sales workstation you hold in your hand:
 * high contrast, dense but tappable, and colour reserved for call state and
 * lead temperature so nothing else competes for attention.
 */

export const colors = {
  background: "#0F1216",
  surface: "#171B21",
  surfaceMuted: "#1E232B",
  surfaceRaised: "#252B34",
  border: "#2A313B",
  borderStrong: "#3A424E",

  text: "#F2F5F8",
  textMuted: "#9BA6B4",
  textFaint: "#6B7684",

  primary: "#4C8DFF",
  primarySoft: "#17273F",
  onPrimary: "#0B1220",

  success: "#3FBF7F",
  successSoft: "#12291F",
  warning: "#E8A33D",
  warningSoft: "#2C2213",
  /** Pro and upgrade prompts. */
  gold: "#F5C542",
  danger: "#F0605F",
  dangerSoft: "#301719",
  info: "#4FB3E8",
  infoSoft: "#132833",

  hot: "#F0605F",
  warm: "#E8A33D",
  cold: "#4FB3E8",

  /* Home screen outcome bubbles. */
  bubbleAccent: "#22C3F5",
  /** Ring on low-emphasis bubbles. */
  bubbleAccentDim: "rgba(34,195,245,0.45)",
  /** The faint inner ring, a few points inside the main one. */
  bubbleAccentFaint: "rgba(34,195,245,0.16)",
  /** Translucent rings that stand in for a coloured glow on Android. */
  bubbleGlowAndroid: "rgba(34,195,245,0.14)",
  bubbleFillCenter: "#13233A",
  /** Slightly lighter centre for the emphasised (Booked) bubble. */
  bubbleFillCenterLit: "#1B3452",
  bubbleFillEdge: "#04080F",
  bubbleLabel: "#C9D6E3",

  /* Dial pad. The ring and fill reuse the bubble accent and fill colours. */
  /** Top-left of a key's diagonal fill. */
  keyFillTop: "#132A45",
  /** Bottom-right of a key's diagonal fill. */
  keyFillBottom: "#050A12",
  /** Laid over a key while it's held, to brighten the fill. */
  keyPressHighlight: "rgba(34,195,245,0.12)",
  keyLetters: "#9FB0C3",
  /** Faint fill inside the backspace ring. */
  keyGhostFill: "rgba(34,195,245,0.08)",
  /* Glow cards and status pills. Card fill runs keyFillTop -> emptyBadgeEdge. */
  /** Accent at about 70%, for pill borders. */
  accentRing: "rgba(34,195,245,0.7)",
  /** Warning at about 70% and 8%, for the "Due now" pill. */
  warningRing: "rgba(232,163,61,0.7)",
  warningFaint: "rgba(232,163,61,0.08)",
  /** Blue-grey for small uppercase section labels. */
  sectionLabel: "#9FB0C3",

  /* Power dialer ("HUD") screen. */
  hudBackground: "#070F1A",
  /** Secondary text on the HUD screens. */
  hudMuted: "#8FA3B8",
  /** Quiet cards (up next rows, notes, history): no glow. */
  hudCard: "#0B1729",
  hudBorder: "#1C2C44",
  /** Neutral outcome pills: a light hairline. */
  hudLightBorder: "rgba(201,214,227,0.38)",
  hudAvatar: "#16263D",
  /** Empty part of a progress bar. */
  hudTrack: "#15233A",

  /* Empty-state icon badge. */
  emptyBadgeCenter: "#13294A",
  emptyBadgeEdge: "#0A1426",

  /** Text and icon on an accent-filled button. */
  onAccent: "#04121F",

  /* Neon names for the accent, used on the Import screen. Same cyan as the bubbles. */
  neon: "#22C3F5",
  /** Hairline borders on rows that need attention without alarm. */
  neonDim: "rgba(34,195,245,0.45)",
  /** Selected-row fill. */
  neonFaint: "rgba(34,195,245,0.10)",
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 6,
  md: 10,
  lg: 14,
  pill: 999,
} as const;

/** Numbers that change in place (timers, counters) must not jitter. */
export const type: { tabular: TextStyle } = {
  tabular: { fontVariant: ["tabular-nums"] },
};

export const temperatureColor: Record<string, string> = {
  hot: colors.hot,
  warm: colors.warm,
  cold: colors.cold,
  unclassified: colors.textFaint,
};

/**
 * Priority tier colours, keyed by tier.
 *
 * Deliberately quieter than the status pills: priority is a hint about where
 * to spend the next ten minutes, not a fact about the lead, and it must not
 * out-shout the call state on the same row.
 */
export const priorityColor: Record<string, { fg: string; bg: string }> = {
  highest: { fg: colors.success, bg: colors.successSoft },
  high: { fg: colors.info, bg: colors.infoSoft },
  neutral: { fg: colors.textMuted, bg: colors.surfaceMuted },
  lower: { fg: colors.warning, bg: colors.warningSoft },
  lowest: { fg: colors.textFaint, bg: colors.surfaceMuted },
  excluded: { fg: colors.danger, bg: colors.dangerSoft },
};

/** Status pill colours, keyed by lead status. */
export const statusColor: Record<string, { fg: string; bg: string }> = {
  new: { fg: colors.textMuted, bg: colors.surfaceMuted },
  attempted: { fg: colors.info, bg: colors.infoSoft },
  answered: { fg: colors.success, bg: colors.successSoft },
  interested: { fg: colors.success, bg: colors.successSoft },
  follow_up: { fg: colors.warning, bg: colors.warningSoft },
  not_interested: { fg: colors.textMuted, bg: colors.surfaceMuted },
  wrong_number: { fg: colors.danger, bg: colors.dangerSoft },
  bad_number: { fg: colors.danger, bg: colors.dangerSoft },
  disconnected: { fg: colors.danger, bg: colors.dangerSoft },
  dnc: { fg: colors.danger, bg: colors.dangerSoft },
  sale: { fg: colors.success, bg: colors.successSoft },
  completed: { fg: colors.textMuted, bg: colors.surfaceMuted },
  max_attempts: { fg: colors.textMuted, bg: colors.surfaceMuted },
};

export const STATUS_LABELS: Record<string, string> = {
  new: "Uncalled",
  attempted: "Attempted",
  answered: "Answered",
  interested: "Interested",
  follow_up: "Follow Up",
  not_interested: "Not Interested",
  wrong_number: "Wrong Number",
  bad_number: "Bad Number",
  disconnected: "Disconnected",
  dnc: "Do Not Call",
  sale: "Sale",
  completed: "Completed",
  max_attempts: "Max attempts",
};
