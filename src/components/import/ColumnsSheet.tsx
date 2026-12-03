import { Ionicons } from "@expo/vector-icons";
import { useMemo, useState } from "react";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { sampleValues, type RawRow } from "@/lib/imports/filter";
import { FIELD_LABELS, LEAD_FIELDS, type ColumnMapping, type LeadField } from "@/lib/imports/mapping";
import { colors, spacing } from "@/theme";
import { Sheet, SheetOption, sheetStyles } from "./Sheet";

/** App fields in the order the Columns card and sheet list them: the essentials first. */
export const FIELD_ORDER: LeadField[] = [
  "phonePrimary",
  "fullName",
  "firstName",
  "lastName",
  "city",
  "state",
  ...LEAD_FIELDS.filter(
    (f) => !["phonePrimary", "fullName", "firstName", "lastName", "city", "state"].includes(f),
  ),
];

/** The column a field reads from, if any. */
export function columnFor(mapping: ColumnMapping, field: LeadField): string | null {
  for (const [header, mapped] of Object.entries(mapping)) if (mapped === field) return header;
  return null;
}

type View_ = { step: "fields" } | { step: "column"; field: LeadField } | { step: "field"; header: string };

type Item =
  | { kind: "caps"; label: string }
  | { kind: "field"; field: LeadField }
  | { kind: "header"; header: string }
  | { kind: "team"; columns: string[] };

/**
 * Change which file column feeds each app field.
 *
 * Opens on the app's fields; tapping one lists the file's columns with a few
 * sample values each. "All columns" goes the other way, for mapping a column
 * that was ignored.
 */
export function ColumnsSheet({
  visible,
  headers,
  rows,
  mapping,
  teamColumns,
  initialField,
  onRemap,
  onClose,
}: {
  visible: boolean;
  headers: string[];
  rows: readonly RawRow[];
  mapping: ColumnMapping;
  teamColumns: string[];
  /** Open straight on this field's column list. */
  initialField?: LeadField | null;
  onRemap: (header: string, field: LeadField | "") => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View_>(initialField ? { step: "column", field: initialField } : { step: "fields" });
  const [query, setQuery] = useState("");
  // Re-opened, the sheet starts over where it was asked to.
  const [lastOpen, setLastOpen] = useState({ visible, initialField });
  if (lastOpen.visible !== visible || lastOpen.initialField !== initialField) {
    setLastOpen({ visible, initialField });
    if (visible) {
      setView(initialField ? { step: "column", field: initialField } : { step: "fields" });
      setQuery("");
    }
  }

  const back = () => {
    setQuery("");
    setView({ step: "fields" });
  };

  const fieldItems = useMemo<Item[]>(
    () => [
      { kind: "caps", label: "APP FIELDS" },
      ...FIELD_ORDER.map((field) => ({ kind: "field" as const, field })),
      { kind: "team", columns: teamColumns },
      { kind: "caps", label: "ALL COLUMNS" },
      ...headers.map((header) => ({ kind: "header" as const, header })),
    ],
    [headers, teamColumns],
  );

  const matchingHeaders = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? headers.filter((h) => h.toLowerCase().includes(term)) : headers;
  }, [headers, query]);

  if (view.step === "column") {
    const field = view.field;
    const current = columnFor(mapping, field);
    return (
      <Sheet visible={visible} title={FIELD_LABELS[field]} onClose={onClose} onBack={back} tall>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search columns"
          placeholderTextColor={colors.hudMuted}
          style={[sheetStyles.input, { marginBottom: spacing.sm }]}
          autoCorrect={false}
          accessibilityLabel="Search columns"
        />
        <FlatList
          data={matchingHeaders}
          keyExtractor={(h) => h}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <SheetOption
              label="Not matched"
              detail={field === "phonePrimary" ? "Phone is needed to import" : "Leave this field empty"}
              selected={current === null}
              onPress={() => {
                if (current) onRemap(current, "");
                back();
              }}
            />
          }
          renderItem={({ item }) => {
            const other = mapping[item] && mapping[item] !== field ? FIELD_LABELS[mapping[item] as LeadField] : null;
            const samples = sampleValues(rows, item);
            return (
              <SheetOption
                label={item}
                detail={
                  (samples.length ? samples.join(" · ") : "Empty column") + (other ? `  (now ${other})` : "")
                }
                selected={current === item}
                onPress={() => {
                  onRemap(item, field);
                  back();
                }}
              />
            );
          }}
        />
      </Sheet>
    );
  }

  if (view.step === "field") {
    const header = view.header;
    const current = mapping[header] || "";
    const samples = sampleValues(rows, header);
    return (
      <Sheet visible={visible} title={header} onClose={onClose} onBack={back} tall>
        <Text style={[sheetStyles.muted, { marginBottom: spacing.sm }]} numberOfLines={2}>
          {samples.length ? samples.join(" · ") : "Empty column"}
        </Text>
        <FlatList
          data={["" as const, ...FIELD_ORDER]}
          keyExtractor={(f) => f || "ignore"}
          renderItem={({ item }) => (
            <SheetOption
              label={item ? FIELD_LABELS[item] : "Ignore"}
              selected={current === item}
              onPress={() => {
                onRemap(header, item);
                back();
              }}
            />
          )}
        />
      </Sheet>
    );
  }

  return (
    <Sheet visible={visible} title="Columns" onClose={onClose} tall>
      <FlatList
        data={fieldItems}
        keyExtractor={(item, i) =>
          item.kind === "field" ? `f:${item.field}` : item.kind === "header" ? `h:${item.header}` : `${item.kind}:${i}`
        }
        renderItem={({ item }) => {
          if (item.kind === "caps") return <Text style={sheetStyles.caps}>{item.label}</Text>;
          if (item.kind === "team") {
            return (
              <View style={sheetStyles.row}>
                <Ionicons name="people" size={18} color={item.columns.length ? colors.neon : colors.hudMuted} />
                <View style={{ flex: 1 }}>
                  <Text style={sheetStyles.rowTitle}>Team notes</Text>
                  <Text style={sheetStyles.rowDetail}>
                    {item.columns.length
                      ? `From ${item.columns.join(", ")}`
                      : "Columns headed by initials, like AR or DW. None found."}
                  </Text>
                </View>
              </View>
            );
          }
          if (item.kind === "field") {
            const column = columnFor(mapping, item.field);
            return (
              <Pressable
                onPress={() => setView({ step: "column", field: item.field })}
                style={({ pressed }) => [sheetStyles.row, pressed && { opacity: 0.7 }]}
                accessibilityRole="button"
              >
                <Ionicons
                  name={column ? "checkmark-circle" : "ellipse-outline"}
                  size={18}
                  color={column ? colors.neon : colors.hudMuted}
                />
                <View style={{ flex: 1 }}>
                  <Text style={sheetStyles.rowTitle}>
                    {FIELD_LABELS[item.field]}
                    {item.field === "phonePrimary" ? <Text style={sheetStyles.muted}>  required</Text> : null}
                  </Text>
                  <Text style={sheetStyles.rowDetail} numberOfLines={1}>
                    {column ?? "Not matched"}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color={colors.hudMuted} />
              </Pressable>
            );
          }
          const mapped = mapping[item.header];
          return (
            <Pressable
              onPress={() => setView({ step: "field", header: item.header })}
              style={({ pressed }) => [sheetStyles.row, pressed && { opacity: 0.7 }]}
              accessibilityRole="button"
            >
              <View style={{ flex: 1 }}>
                <Text style={sheetStyles.rowTitle} numberOfLines={1}>
                  {item.header}
                </Text>
                <Text style={sheetStyles.rowDetail} numberOfLines={1}>
                  {sampleValues(rows, item.header).join(" · ") || "Empty column"}
                </Text>
              </View>
              <Text style={[sheetStyles.muted, mapped ? { color: colors.neon } : null]}>
                {mapped ? FIELD_LABELS[mapped] : teamColumns.includes(item.header) ? "Team notes" : "Ignored"}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.hudMuted} />
            </Pressable>
          );
        }}
      />
    </Sheet>
  );
}
