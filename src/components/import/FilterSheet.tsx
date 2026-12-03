import { Ionicons } from "@expo/vector-icons";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "@/components/ui";
import {
  cachedProfile,
  cellMatches,
  countMatches,
  modeFor,
  profileColumn,
  sampleValues,
  TEXT_OP_LABELS,
  type ColumnProfile,
  type RawRow,
  type RowFilter,
  type TextOp,
} from "@/lib/imports/filter";
import { FIELD_LABELS, type ColumnMapping, type LeadField } from "@/lib/imports/mapping";
import { colors, spacing } from "@/theme";
import { Sheet, sheetStyles } from "./Sheet";

/**
 * A column's distinct values, counted after the row has drawn rather than
 * while it draws, so opening the sheet on a 50,000-row file stays responsive.
 * Each column is counted once and remembered.
 */
function useLazyProfile(rows: readonly RawRow[], column: string | null): ColumnProfile | null {
  const cached = column ? cachedProfile(rows, column) : undefined;
  const [, setCounted] = useState(0);
  useEffect(() => {
    if (!column || cached) return;
    const handle = setTimeout(() => {
      profileColumn(rows, column);
      setCounted((n) => n + 1);
    }, 0);
    return () => clearTimeout(handle);
  }, [rows, column, cached]);
  return cached ?? null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(handle);
  }, [value, ms]);
  return settled;
}

/**
 * Columns in the order step A offers them: City and State first when the file
 * has them, then the other mapped fields, then everything else as it appears.
 */
export function suggestedOrder(headers: string[], mapping: ColumnMapping, lastUsed: string | null): string[] {
  const rank = (header: string) => {
    if (header === lastUsed) return 0;
    const field = mapping[header];
    if (field === "city") return 1;
    if (field === "state") return 2;
    if (field) return 3;
    return 4;
  };
  return headers
    .map((header, i) => ({ header, i, r: rank(header) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.header);
}

export function FilterSheet({
  visible,
  headers,
  rows,
  mapping,
  current,
  lastUsedColumn,
  previewColumns,
  onApply,
  onRemove,
  onClose,
}: {
  visible: boolean;
  headers: string[];
  rows: readonly RawRow[];
  mapping: ColumnMapping;
  /** The filter in force, if any. Its column opens straight to step B. */
  current: RowFilter | null;
  /** The column filtered on last time for this list: highlighted, never applied. */
  lastUsedColumn: string | null;
  /** Columns that identify a row in the text-match preview. */
  previewColumns: { name: string | null; phone: string | null };
  onApply: (filter: RowFilter) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [column, setColumn] = useState<string | null>(current?.column ?? null);
  const [opened, setOpened] = useState(visible);
  if (opened !== visible) {
    setOpened(visible);
    if (visible) setColumn(current?.column ?? null);
  }

  if (!column) {
    return (
      <ColumnStep
        visible={visible}
        headers={headers}
        rows={rows}
        mapping={mapping}
        lastUsedColumn={lastUsedColumn}
        hasFilter={current !== null}
        onPick={setColumn}
        onRemove={onRemove}
        onClose={onClose}
      />
    );
  }

  return (
    <ValueStep
      // A different column starts its choices fresh.
      key={column}
      visible={visible}
      column={column}
      rows={rows}
      current={current?.column === column ? current : null}
      hasFilter={current !== null}
      previewColumns={previewColumns}
      onBack={() => setColumn(null)}
      onApply={onApply}
      onRemove={onRemove}
      onClose={onClose}
    />
  );
}

/* ----------------------------------------------------- step A: column --- */

function ColumnStep({
  visible,
  headers,
  rows,
  mapping,
  lastUsedColumn,
  hasFilter,
  onPick,
  onRemove,
  onClose,
}: {
  visible: boolean;
  headers: string[];
  rows: readonly RawRow[];
  mapping: ColumnMapping;
  lastUsedColumn: string | null;
  hasFilter: boolean;
  onPick: (column: string) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const term = useDeferredValue(query.trim().toLowerCase());
  const ordered = useMemo(
    () => suggestedOrder(headers, mapping, lastUsedColumn && headers.includes(lastUsedColumn) ? lastUsedColumn : null),
    [headers, mapping, lastUsedColumn],
  );
  const shown = useMemo(
    () => (term ? ordered.filter((h) => h.toLowerCase().includes(term)) : ordered),
    [ordered, term],
  );

  return (
    <Sheet
      visible={visible}
      title="Filter by column"
      onClose={onClose}
      tall
      footer={hasFilter ? <Button label="Remove filter" variant="secondary" fullWidth onPress={onRemove} /> : undefined}
    >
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
        data={shown}
        keyExtractor={(h) => h}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        // Only rows near the screen draw, so only those columns get counted.
        windowSize={3}
        renderItem={({ item }) => (
          <ColumnRow
            header={item}
            rows={rows}
            field={mapping[item] || null}
            lastUsed={item === lastUsedColumn}
            onPress={() => onPick(item)}
          />
        )}
        ListEmptyComponent={<Text style={sheetStyles.muted}>No column matches “{query.trim()}”.</Text>}
      />
    </Sheet>
  );
}

function ColumnRow({
  header,
  rows,
  field,
  lastUsed,
  onPress,
}: {
  header: string;
  rows: readonly RawRow[];
  field: LeadField | null;
  lastUsed: boolean;
  onPress: () => void;
}) {
  const profile = useLazyProfile(rows, header);
  const samples = sampleValues(rows, header);
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [sheetStyles.row, lastUsed && s.lastUsed, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityHint="Choose values from this column"
    >
      <View style={{ flex: 1 }}>
        <Text style={sheetStyles.rowTitle} numberOfLines={1}>
          {header}
          {field ? <Text style={s.tag}>  {FIELD_LABELS[field]}</Text> : null}
          {lastUsed ? <Text style={s.tag}>  last used</Text> : null}
        </Text>
        <Text style={sheetStyles.rowDetail} numberOfLines={1}>
          {samples.length ? samples.join(" · ") : "Empty column"}
        </Text>
      </View>
      <Text style={sheetStyles.muted}>
        {profile ? `${profile.distinct.toLocaleString()} values` : "…"}
      </Text>
      <Ionicons name="chevron-forward" size={16} color={colors.hudMuted} />
    </Pressable>
  );
}

/* ----------------------------------------------------- step B: values --- */

function ValueStep({
  visible,
  column,
  rows,
  current,
  hasFilter,
  previewColumns,
  onBack,
  onApply,
  onRemove,
  onClose,
}: {
  visible: boolean;
  column: string;
  rows: readonly RawRow[];
  current: RowFilter | null;
  hasFilter: boolean;
  previewColumns: { name: string | null; phone: string | null };
  onBack: () => void;
  onApply: (filter: RowFilter) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const profile = useLazyProfile(rows, column);

  return (
    <Sheet visible={visible} title={column} onClose={onClose} onBack={onBack} tall>
      {!profile ? (
        <View style={s.loading}>
          <ActivityIndicator color={colors.neon} />
          <Text style={sheetStyles.muted}>Counting values…</Text>
        </View>
      ) : modeFor(profile) === "values" ? (
        <ValueList
          profile={profile}
          current={current?.mode === "values" ? current : null}
          hasFilter={hasFilter}
          onApply={onApply}
          onRemove={onRemove}
        />
      ) : (
        <TextMatch
          profile={profile}
          rows={rows}
          current={current?.mode === "text" ? current : null}
          hasFilter={hasFilter}
          previewColumns={previewColumns}
          onApply={onApply}
          onRemove={onRemove}
        />
      )}
    </Sheet>
  );
}

function MatchFooter({
  count,
  canApply,
  hasFilter,
  onApply,
  onRemove,
}: {
  count: number;
  canApply: boolean;
  hasFilter: boolean;
  onApply: () => void;
  onRemove: () => void;
}) {
  return (
    <View style={s.footer}>
      <Text style={s.matchCount} accessibilityLiveRegion="polite">
        {count.toLocaleString()} {count === 1 ? "lead matches" : "leads match"}
      </Text>
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        {hasFilter ? (
          <Button label="Remove filter" variant="secondary" onPress={onRemove} style={{ flex: 1 }} />
        ) : null}
        <Button label="Apply" variant="accent" glow onPress={onApply} disabled={!canApply} style={{ flex: 1 }} />
      </View>
    </View>
  );
}

type ValueRow = { key: string; label: string; count: number };

function ValueList({
  profile,
  current,
  hasFilter,
  onApply,
  onRemove,
}: {
  profile: ColumnProfile;
  current: Extract<RowFilter, { mode: "values" }> | null;
  hasFilter: boolean;
  onApply: (filter: RowFilter) => void;
  onRemove: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(current?.values ?? []));
  const [query, setQuery] = useState("");
  const term = useDeferredValue(query.trim().toLowerCase());

  const all = useMemo<ValueRow[]>(
    () => [
      ...profile.values,
      ...(profile.emptyCount > 0 ? [{ key: "", label: "(Empty)", count: profile.emptyCount }] : []),
    ],
    [profile],
  );
  const shown = useMemo(
    () => (term ? all.filter((v) => (v.key || "(empty)").includes(term)) : all),
    [all, term],
  );
  const countOf = useMemo(() => new Map(all.map((v) => [v.key, v.count])), [all]);
  let matching = 0;
  for (const key of selected) matching += countOf.get(key) ?? 0;

  function toggle(key: string) {
    setSelected((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <View style={{ flex: 1 }}>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder={`Search ${all.length.toLocaleString()} values`}
        placeholderTextColor={colors.hudMuted}
        style={sheetStyles.input}
        autoCorrect={false}
        accessibilityLabel="Search values"
      />
      <View style={s.bulk}>
        <Pressable
          onPress={() => setSelected((now) => new Set([...now, ...shown.map((v) => v.key)]))}
          hitSlop={8}
          accessibilityRole="button"
        >
          <Text style={sheetStyles.link}>Select all</Text>
        </Pressable>
        <Pressable onPress={() => setSelected(new Set())} hitSlop={8} accessibilityRole="button">
          <Text style={sheetStyles.link}>Clear</Text>
        </Pressable>
        <Text style={[sheetStyles.muted, { marginLeft: "auto" }]}>
          {selected.size.toLocaleString()} selected
        </Text>
      </View>
      <FlatList
        style={{ flex: 1 }}
        data={shown}
        keyExtractor={(v) => v.key || "__empty__"}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        renderItem={({ item }) => {
          const on = selected.has(item.key);
          return (
            <Pressable
              onPress={() => toggle(item.key)}
              style={({ pressed }) => [sheetStyles.row, pressed && { opacity: 0.7 }]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on }}
            >
              <Ionicons name={on ? "checkbox" : "square-outline"} size={20} color={on ? colors.neon : colors.hudMuted} />
              <Text
                style={[sheetStyles.rowTitle, { flex: 1 }, item.key === "" && { color: colors.hudMuted }]}
                numberOfLines={1}
              >
                {item.label}
              </Text>
              <Text style={sheetStyles.muted}>{item.count.toLocaleString()}</Text>
            </Pressable>
          );
        }}
        ListEmptyComponent={<Text style={[sheetStyles.muted, { marginTop: spacing.md }]}>No value matches “{query.trim()}”.</Text>}
      />
      <MatchFooter
        count={matching}
        canApply={selected.size > 0}
        hasFilter={hasFilter}
        onApply={() => onApply({ column: profile.column, mode: "values", values: [...selected] })}
        onRemove={onRemove}
      />
    </View>
  );
}

const OPS: TextOp[] = ["contains", "startsWith", "equals"];

function TextMatch({
  profile,
  rows,
  current,
  hasFilter,
  previewColumns,
  onApply,
  onRemove,
}: {
  profile: ColumnProfile;
  rows: readonly RawRow[];
  current: Extract<RowFilter, { mode: "text" }> | null;
  hasFilter: boolean;
  previewColumns: { name: string | null; phone: string | null };
  onApply: (filter: RowFilter) => void;
  onRemove: () => void;
}) {
  const [op, setOp] = useState<TextOp>(current?.op ?? "contains");
  const [text, setText] = useState(current?.text ?? "");
  const settledText = useDebounced(text, 150);
  const filter: RowFilter = { column: profile.column, mode: "text", op, text: settledText };
  const active = settledText.trim().length > 0;

  const { count, preview } = useMemo(() => {
    if (!active) return { count: 0, preview: [] as RawRow[] };
    const f: RowFilter = { column: profile.column, mode: "text", op, text: settledText };
    const count = countMatches(rows, [f]);
    const preview: RawRow[] = [];
    for (const row of rows) {
      if (preview.length >= 5) break;
      if (cellMatches(row[profile.column], f)) preview.push(row);
    }
    return { count, preview };
  }, [rows, profile.column, op, settledText, active]);

  return (
    <View style={{ flex: 1 }}>
      <Text style={[sheetStyles.muted, { marginBottom: spacing.sm }]}>
        {profile.distinct.toLocaleString()} different values, too many to list. Match on text instead.
      </Text>
      <View style={s.segment} accessibilityRole="radiogroup">
        {OPS.map((value) => {
          const on = op === value;
          return (
            <Pressable
              key={value}
              onPress={() => setOp(value)}
              style={[s.segmentItem, on && s.segmentOn]}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
            >
              <Text style={[s.segmentText, on && { color: colors.neon }]}>{TEXT_OP_LABELS[value]}</Text>
            </Pressable>
          );
        })}
      </View>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={`Text in ${profile.column}`}
        placeholderTextColor={colors.hudMuted}
        style={sheetStyles.input}
        autoCorrect={false}
        autoCapitalize="none"
        accessibilityLabel={`Text to match in ${profile.column}`}
      />
      <Text style={sheetStyles.caps}>{active ? "FIRST MATCHES" : "PREVIEW"}</Text>
      <FlatList
        style={{ flex: 1 }}
        data={preview}
        keyExtractor={(_, i) => String(i)}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => {
          const name = previewColumns.name ? String(item[previewColumns.name] ?? "").trim() : "";
          const phone = previewColumns.phone ? String(item[previewColumns.phone] ?? "").trim() : "";
          return (
            <View style={sheetStyles.row}>
              <View style={{ flex: 1 }}>
                <Text style={sheetStyles.rowTitle} numberOfLines={1}>
                  {String(item[profile.column] ?? "").trim()}
                </Text>
                <Text style={sheetStyles.rowDetail} numberOfLines={1}>
                  {[name, phone].filter(Boolean).join(" · ")}
                </Text>
              </View>
            </View>
          );
        }}
        ListEmptyComponent={
          <Text style={sheetStyles.muted}>{active ? "No rows match." : "Type to see matching rows."}</Text>
        }
      />
      <MatchFooter
        count={count}
        canApply={active && settledText === text}
        hasFilter={hasFilter}
        onApply={() => onApply(filter)}
        onRemove={onRemove}
      />
    </View>
  );
}

const s = StyleSheet.create({
  loading: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm },
  tag: { color: colors.neon, fontSize: 12, fontWeight: "600" },
  lastUsed: { backgroundColor: colors.neonFaint, borderRadius: 10, paddingHorizontal: 8 },
  bulk: { flexDirection: "row", alignItems: "center", gap: spacing.lg, paddingVertical: spacing.md },
  footer: { paddingTop: spacing.md, gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hudBorder },
  matchCount: { color: colors.text, fontSize: 15, fontWeight: "700", textAlign: "center" },
  segment: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: colors.hudBorder,
    borderRadius: 14,
    padding: 3,
    marginBottom: spacing.sm,
  },
  segmentItem: { flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: 11 },
  segmentOn: { backgroundColor: colors.neonFaint, borderWidth: 1, borderColor: colors.neon },
  segmentText: { color: colors.hudMuted, fontSize: 13, fontWeight: "700" },
});
