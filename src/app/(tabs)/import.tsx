import { Ionicons } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlowCard } from "@/components/GlowCard";
import { ColumnsSheet, columnFor } from "@/components/import/ColumnsSheet";
import { FilterSheet } from "@/components/import/FilterSheet";
import { ReviewSheet, type Problem } from "@/components/import/ReviewSheet";
import { DUPLICATE_OPTIONS, DuplicatesSheet, SaveToSheet } from "@/components/import/SettingsSheets";
import { Body, Button, EmptyState } from "@/components/ui";
import { analyzeRows, summarize } from "@/lib/imports/analyze";
import { looksLikeInitials } from "@/lib/imports/coworkers";
import { cachedProfile, describeFilter, filterRowIndexes, type RowFilter } from "@/lib/imports/filter";
import { applyMapping, detectMapping, FIELD_LABELS, type ColumnMapping, type LeadField } from "@/lib/imports/mapping";
import {
  assertSupportedSpreadsheet,
  extensionOf,
  ImportParseError,
  parseCsvText,
  parseXlsxBytes,
  type ParsedSheet,
} from "@/lib/imports/spreadsheet";
import { EMPTY_IMPORT_ROW, type DuplicateStrategy, type ImportRowInput } from "@/lib/imports/types";
import { startTrace } from "@/lib/debug";
import { useQuery } from "@/lib/use-query";
import { commitImport } from "@/services/imports";
import { phoneIndexForList } from "@/services/leads";
import { listsWithStats } from "@/services/lists";
import { extractLeadsFromImage, isOcrConfigured, OcrFailedError, OcrUnavailableError } from "@/services/ocr";
import { getLastFilterColumn, setLastFilterColumn } from "@/services/settings";
import { getSuppressedSet } from "@/services/suppression";
import { colors, spacing } from "@/theme";

/**
 * Import: pick a file or photograph a lead sheet, then one summary screen.
 *
 * Every choice already has a sensible default (a new list named after the
 * file, duplicates skipped, columns detected, no filter), shown as one row
 * each; tapping a row opens a sheet to change it. The Import button sits in a
 * footer that never scrolls away. Nothing reaches the database until it is
 * tapped, and every rejected row can be reviewed first.
 */

type Source =
  | { kind: "spreadsheet"; filename: string; sheet: ParsedSheet }
  | { kind: "image"; filename: string };

type SheetName = "saveTo" | "duplicates" | "columns" | "filter" | "review";

/** Fields the Columns card always lists; the rest appear once something feeds them. */
const CORE_FIELDS: LeadField[] = ["phonePrimary", "city", "state"];
const NAME_FIELDS: LeadField[] = ["fullName", "firstName", "lastName"];

const fmt = (n: number) => n.toLocaleString();

export default function ImportScreen() {
  const insets = useSafeAreaInsets();
  const { data: lists } = useQuery(() => listsWithStats());

  const [busy, setBusy] = useState<string | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  /** One per file row, same order, so a filter on the raw rows indexes these too. */
  const [rows, setRows] = useState<ImportRowInput[]>([]);
  const [ocrReady, setOcrReady] = useState(false);

  const [targetListId, setTargetListId] = useState<number | null>(null);
  const [newListName, setNewListName] = useState("");
  const [strategy, setStrategy] = useState<DuplicateStrategy>("skip");

  /** AND-ed together. One at a time for now; a list so more can come later. */
  const [filters, setFilters] = useState<RowFilter[]>([]);
  /** Rows left out from the Review sheet, by index. */
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());

  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [columnsField, setColumnsField] = useState<LeadField | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    void isOcrConfigured().then(setOcrReady);
  }, []);

  /* ------------------------------------------------------------ analysis -- */

  const rawRows = source?.kind === "spreadsheet" ? source.sheet.rows : null;
  const headers = useMemo(() => (source?.kind === "spreadsheet" ? source.sheet.headers : []), [source]);

  /**
   * Columns headed by somebody's initials that no lead field claimed: kept as
   * team notes. Shown before committing because a colleague column that isn't
   * picked up here won't be imported.
   */
  const teamColumns = useMemo(
    () => headers.filter((header) => !mapping[header] && looksLikeInitials(header)),
    [headers, mapping],
  );

  // Filtering 50,000 rows can take a moment; let typing and taps go first.
  const deferredFilters = useDeferredValue(filters);
  const passing = useMemo(() => {
    if (!rawRows || deferredFilters.length === 0) return null;
    return filterRowIndexes(rawRows, deferredFilters);
  }, [rawRows, deferredFilters]);

  const included = useMemo(() => {
    const indexes = passing ?? rows.map((_, i) => i);
    const out: { row: ImportRowInput; index: number }[] = [];
    for (const index of indexes) {
      const row = rows[index];
      if (row && !skipped.has(index)) out.push({ row, index });
    }
    return out;
  }, [passing, rows, skipped]);

  const deferredIncluded = useDeferredValue(included);
  const analysis = useMemo(() => {
    if (deferredIncluded.length === 0) return null;
    const analyzed = analyzeRows(
      deferredIncluded.map((entry) => entry.row),
      {
        existingPhones: targetListId ? phoneIndexForList(targetListId) : new Map(),
        suppressedPhones: getSuppressedSet(),
      },
    );
    return { rows: analyzed, summary: summarize(analyzed) };
  }, [deferredIncluded, targetListId]);

  /** Rows that won't import as they are. Duplicates only count when they'd be skipped. */
  const problems = useMemo<Problem[]>(() => {
    if (!analysis) return [];
    const out: Problem[] = [];
    analysis.rows.forEach((entry, position) => {
      if (entry.status === "valid") return;
      if (entry.status === "duplicate" && strategy !== "skip") return;
      const original = deferredIncluded[position];
      if (!original) return;
      out.push({ index: original.index, row: original.row, status: entry.status, message: entry.message });
    });
    return out;
  }, [analysis, strategy, deferredIncluded]);

  const importable =
    (analysis?.summary.valid ?? 0) + (strategy !== "skip" ? (analysis?.summary.duplicates ?? 0) : 0);

  /* ---------------------------------------------------------- file pick -- */

  const pickSpreadsheet = useCallback(async () => {
    const trace = startTrace("import");
    trace("picker opened");

    const result = await DocumentPicker.getDocumentAsync({
      type: ["text/csv", "text/comma-separated-values", "text/plain", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "*/*"],
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets?.[0]) {
      trace("picker cancelled");
      return;
    }

    const asset = result.assets[0];
    trace("picked", { name: asset.name, size: asset.size, mimeType: asset.mimeType });
    setBusy("Reading file…");
    try {
      assertSupportedSpreadsheet(asset.name);
      const file = new File(asset.uri);
      const ext = extensionOf(asset.name);
      trace("file opened", { ext });

      let parsed: ParsedSheet;
      if (ext === ".xlsx" || ext === ".xlsm") {
        const bytes = await file.bytes();
        trace("bytes read", { bytes: bytes.length });
        parsed = await parseXlsxBytes(bytes);
      } else {
        const text = await file.text();
        trace("text read", { chars: text.length });
        parsed = parseCsvText(text);
      }
      trace("parsed", { headers: parsed.headers.length, rows: parsed.rows.length });

      const detected = detectMapping(parsed.headers, parsed.rows);
      trace("mapping detected", { mapped: Object.values(detected).filter(Boolean).length });

      const mapped = applyMapping(parsed.rows, detected);
      trace("mapping applied", { rows: mapped.length });

      setSource({ kind: "spreadsheet", filename: asset.name, sheet: parsed });
      setMapping(detected);
      setRows(mapped);
      setFilters([]);
      setSkipped(new Set());
      setNewListName(asset.name.replace(/\.[^.]+$/, "").slice(0, 60));
      trace("state set — handing off to render");

      if (parsed.truncated) {
        Alert.alert(
          "Large file",
          `This sheet holds more rows than can be read on a phone, so the first ${fmt(mapped.length)} were taken. Split the file if you need the rest.`,
        );
      }
    } catch (error) {
      trace("failed", { error: error instanceof Error ? error.message : String(error) });
      const message = error instanceof ImportParseError ? error.message : "Could not read that file.";
      Alert.alert("Import failed", message);
    } finally {
      setBusy(null);
      trace("spinner cleared");
    }
  }, []);

  const pickImage = useCallback(
    async (from: "camera" | "library") => {
      if (!ocrReady) {
        Alert.alert(
          "Image extraction is not configured",
          "Add a Claude API key in Settings to read leads from photos. Spreadsheet importing works without it.",
        );
        return;
      }

      const permission =
        from === "camera"
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert("Permission needed", `Allow ${from} access to import from a picture.`);
        return;
      }

      const result =
        from === "camera"
          ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.7 })
          : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.7 });

      if (result.canceled || !result.assets?.[0]?.base64) return;
      const asset = result.assets[0];

      setBusy("Reading the picture…");
      try {
        const extracted = await extractLeadsFromImage(asset.base64!, asset.mimeType ?? "image/jpeg");
        setSource({ kind: "image", filename: asset.fileName ?? "photo" });
        setMapping({});
        setRows(extracted.rows.length > 0 ? extracted.rows : [{ ...EMPTY_IMPORT_ROW }]);
        setFilters([]);
        setSkipped(new Set());
        if (!newListName) setNewListName("Photographed leads");
        if (extracted.warnings.length) {
          Alert.alert("Check before importing", extracted.warnings.join("\n\n"));
        }
      } catch (error) {
        const message =
          error instanceof OcrUnavailableError || error instanceof OcrFailedError
            ? error.message
            : "Could not read that picture.";
        Alert.alert("Extraction failed", message);
      } finally {
        setBusy(null);
      }
    },
    [ocrReady, newListName],
  );

  /* --------------------------------------------------------- edit rows --- */

  function remap(header: string, field: LeadField | "") {
    if (!source || source.kind !== "spreadsheet") return;
    const next: ColumnMapping = { ...mapping, [header]: field };
    // A field belongs to one column only, so clear any previous holder.
    if (field) {
      for (const key of Object.keys(next)) {
        if (key !== header && next[key] === field) next[key] = "";
      }
    }
    setMapping(next);
    setRows(applyMapping(source.sheet.rows, next));
  }

  function editRow(index: number, field: keyof ImportRowInput, value: string) {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  }

  function skipRows(indexes: number[]) {
    setSkipped((current) => new Set([...current, ...indexes]));
  }

  function reset() {
    setSource(null);
    setRows([]);
    setMapping({});
    setFilters([]);
    setSkipped(new Set());
  }

  function openColumns(field: LeadField | null = null) {
    setColumnsField(field);
    setSheet("columns");
  }

  function applyFilter(filter: RowFilter) {
    setFilters([filter]);
    setLastFilterColumn(targetListId, filter.column);
    setSheet(null);
  }

  /* ------------------------------------------------------------ commit --- */

  const hasPhone = source?.kind !== "spreadsheet" || Object.values(mapping).includes("phonePrimary");

  /** Why the button can't import yet, and which sheet fixes it. */
  const blocked: { label: string; fix: () => void } | null = !source
    ? null
    : !hasPhone
      ? { label: "Choose a phone column", fix: () => openColumns("phonePrimary") }
      : included.length === 0
        ? filters.length > 0
          ? { label: "No leads match your filter", fix: () => setSheet("filter") }
          : { label: "No rows to import", fix: () => (source.kind === "spreadsheet" ? openColumns() : reset()) }
        : targetListId === null && !newListName.trim()
          ? { label: "Name the new list", fix: () => setSheet("saveTo") }
          : analysis && importable === 0
            ? { label: "No rows can be imported", fix: () => setSheet("review") }
            : null;

  function commit() {
    if (importing || !source) return;
    setImporting(true);
    // Let the progress state paint before the write, which holds the thread.
    setTimeout(() => {
      try {
        const result = commitImport({
          listId: targetListId ?? undefined,
          newListName: targetListId ? undefined : newListName.trim(),
          sourceType: source.kind === "image" ? "image" : extensionOf(source.filename) === ".csv" ? "csv" : "xlsx",
          originalFilename: source.filename,
          duplicateStrategy: strategy,
          rows: included.map((entry) => entry.row),
        });

        const parts = [`${fmt(result.imported)} imported`];
        if (result.updated) parts.push(`${fmt(result.updated)} updated`);
        if (result.skipped) parts.push(`${fmt(result.skipped)} skipped`);

        reset();

        // Both paths leave this screen: the rows are in the database now, so
        // there is nothing here left to act on.
        Alert.alert("Import complete", parts.join(" · "), [
          { text: "Open list", onPress: () => router.push(`/list/${result.listId}`) },
          { text: "Done", style: "cancel", onPress: () => router.navigate("/") },
        ]);
      } catch (error) {
        Alert.alert("Import failed", error instanceof Error ? error.message : "Could not save the leads.");
      } finally {
        setImporting(false);
      }
    }, 50);
  }

  /* ------------------------------------------------------------ render --- */

  if (busy) {
    return (
      <View style={s.center}>
        <ActivityIndicator color={colors.neon} />
        <Body muted style={{ marginTop: spacing.md }}>
          {busy}
        </Body>
      </View>
    );
  }

  if (!source) {
    return (
      // Same look as the empty Follow-Ups screen: glowing badge, centred, with
      // the main way in as the glowing pill. Scrolls on a short phone.
      <ScrollView
        style={{ backgroundColor: colors.hudBackground }}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + spacing.xxl }}
      >
        <EmptyState
          size="lg"
          icon="cloud-upload-outline"
          title="Add leads"
          description="Everything is reviewed and editable before it is saved."
          action={
            <View>
              <View style={{ gap: spacing.md }}>
                <Button
                  label="Choose a spreadsheet"
                  icon="document-text"
                  variant="accent"
                  size="pill"
                  glow
                  onPress={pickSpreadsheet}
                  fullWidth
                />
                <Button
                  label="Photograph a lead sheet"
                  icon="camera"
                  variant="secondary"
                  onPress={() => void pickImage("camera")}
                  fullWidth
                  style={s.pillSecondary}
                />
                <Button
                  label="Pick a screenshot"
                  icon="images"
                  variant="secondary"
                  onPress={() => void pickImage("library")}
                  fullWidth
                  style={s.pillSecondary}
                />
              </View>

              <View style={{ gap: spacing.sm, marginTop: spacing.xl }}>
                <View style={s.capabilityRow}>
                  <Ionicons name="checkmark-circle" size={15} color={colors.neon} />
                  <Text style={s.capability}>CSV and XLSX always work, no setup.</Text>
                </View>
                <View style={s.capabilityRow}>
                  <Ionicons
                    name={ocrReady ? "checkmark-circle" : "information-circle-outline"}
                    size={15}
                    color={ocrReady ? colors.neon : colors.hudMuted}
                  />
                  <Text style={s.capability}>
                    {ocrReady
                      ? "Picture import is ready."
                      : "Picture import needs a Claude API key. Add one in Settings."}
                  </Text>
                </View>
              </View>
            </View>
          }
        />
      </ScrollView>
    );
  }

  const target = targetListId === null ? null : lists.find((l) => l.id === targetListId);
  const saveToLabel = target ? target.name : `New list: ${newListName.trim() || "unnamed"}`;
  const strategyLabel = DUPLICATE_OPTIONS.find((o) => o.value === strategy)?.label ?? "Skip";

  const nameColumn = columnFor(mapping, "fullName");
  const firstColumn = columnFor(mapping, "firstName");
  const lastColumn = columnFor(mapping, "lastName");
  const nameSource = nameColumn ?? ([firstColumn, lastColumn].filter(Boolean).join(" + ") || null);
  const extraFields = (Object.keys(FIELD_LABELS) as LeadField[]).filter(
    (field) => !CORE_FIELDS.includes(field) && !NAME_FIELDS.includes(field) && columnFor(mapping, field),
  );
  const ignored = headers.filter((h) => !mapping[h] && !teamColumns.includes(h)).length;

  const filter = filters[0] ?? null;
  const filterSummary = filter
    ? `${describeFilter(filter, rawRows ? cachedProfile(rawRows, filter.column) : undefined)} · ${fmt(included.length)} leads`
    : `All ${fmt(included.length)} leads`;

  const problemCounts = {
    invalid: problems.filter((p) => p.status === "invalid").length,
    suppressed: problems.filter((p) => p.status === "suppressed").length,
    duplicate: problems.filter((p) => p.status === "duplicate").length,
  };
  const problemSummary = [
    problemCounts.invalid ? `${fmt(problemCounts.invalid)} bad numbers` : null,
    problemCounts.suppressed ? `${fmt(problemCounts.suppressed)} on DNC` : null,
    problemCounts.duplicate ? `${fmt(problemCounts.duplicate)} duplicates` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const buttonLabel = importing
    ? `Importing ${fmt(included.length)} leads…`
    : blocked
      ? blocked.label
      : `Import ${fmt(importable)} ${importable === 1 ? "lead" : "leads"}`;

  return (
    <View style={s.screen}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
      >
        {/* 1. File */}
        <GlowCard contentStyle={s.fileCard}>
          <View style={s.fileIcon}>
            <Ionicons name={source.kind === "image" ? "image" : "document-text"} size={20} color={colors.neon} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.fileName} numberOfLines={1}>
              {source.filename}
            </Text>
            <Text style={s.muted}>
              {fmt(rows.length)} rows
              {source.kind === "spreadsheet" && source.sheet.sheetName ? ` · ${source.sheet.sheetName}` : ""}
            </Text>
          </View>
          <Pressable
            onPress={() => (source.kind === "spreadsheet" ? void pickSpreadsheet() : reset())}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Choose a different file"
          >
            <Text style={s.link}>Change</Text>
          </Pressable>
        </GlowCard>

        {/* 2. Settings */}
        <View style={s.card}>
          <SummaryRow label="Save to" value={saveToLabel} onPress={() => setSheet("saveTo")} />
          <View style={s.rule} />
          <SummaryRow label="Duplicates" value={strategyLabel} onPress={() => setSheet("duplicates")} />
        </View>

        {/* 3. Columns */}
        {source.kind === "spreadsheet" ? (
          <View style={s.card}>
            <CardHeader title="Columns" action="Edit" onAction={() => openColumns()} />
            <FieldLine label="Phone" column={columnFor(mapping, "phonePrimary")} onPress={() => openColumns("phonePrimary")} />
            <FieldLine label="Name" column={nameSource} onPress={() => openColumns(nameColumn || !firstColumn ? "fullName" : "firstName")} />
            <FieldLine label="City" column={columnFor(mapping, "city")} onPress={() => openColumns("city")} />
            <FieldLine label="State" column={columnFor(mapping, "state")} onPress={() => openColumns("state")} />
            {extraFields.map((field) => (
              <FieldLine key={field} label={FIELD_LABELS[field]} column={columnFor(mapping, field)} onPress={() => openColumns(field)} />
            ))}
            <FieldLine
              label="Team notes"
              column={teamColumns.length ? `${teamColumns.length} ${teamColumns.length === 1 ? "column" : "columns"}` : null}
              onPress={() => openColumns()}
            />
            <Text style={[s.muted, { marginTop: spacing.sm }]}>
              {fmt(ignored)} other {ignored === 1 ? "column" : "columns"} ignored.
            </Text>
          </View>
        ) : null}

        {/* 4. Filter */}
        {source.kind === "spreadsheet" ? (
          <View style={s.card}>
            <CardHeader title="Filter leads" action="Choose" onAction={() => setSheet("filter")} />
            <Pressable onPress={() => setSheet("filter")} accessibilityRole="button" accessibilityHint="Choose which rows to import">
              <Text style={[s.value, !filter && s.mutedValue]} numberOfLines={2}>
                {filterSummary}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* 5. Review */}
        {problems.length > 0 ? (
          <Pressable
            onPress={() => setSheet("review")}
            style={({ pressed }) => [s.reviewRow, pressed && { opacity: 0.75 }]}
            accessibilityRole="button"
          >
            <Ionicons name="alert-circle-outline" size={18} color={colors.neon} />
            <Text style={s.reviewText} numberOfLines={2}>
              {problemSummary}
            </Text>
            <Text style={s.link}>Review {fmt(problems.length)}</Text>
          </Pressable>
        ) : analysis ? (
          <Text style={[s.muted, { textAlign: "center", marginTop: spacing.sm }]}>All rows look good.</Text>
        ) : null}
      </ScrollView>

      {/* 6. Footer: never scrolls away. The tab bar sits below this screen. */}
      <View style={s.footer}>
        <Button
          label={buttonLabel}
          icon={importing ? undefined : blocked ? "arrow-forward" : "download"}
          // Filled neon to import; outlined, still tappable, while it points to what is missing.
          variant={blocked ? "outline" : "accent"}
          glow
          size="lg"
          fullWidth
          loading={importing}
          disabled={importing || (!blocked && importable === 0)}
          onPress={blocked ? blocked.fix : commit}
          style={blocked ? s.blockedButton : undefined}
        />
      </View>

      <SaveToSheet
        visible={sheet === "saveTo"}
        lists={lists}
        targetListId={targetListId}
        newListName={newListName}
        onTarget={setTargetListId}
        onName={setNewListName}
        onClose={() => setSheet(null)}
      />
      <DuplicatesSheet
        visible={sheet === "duplicates"}
        strategy={strategy}
        onChange={setStrategy}
        onClose={() => setSheet(null)}
      />
      {rawRows ? (
        <>
          <ColumnsSheet
            visible={sheet === "columns"}
            headers={headers}
            rows={rawRows}
            mapping={mapping}
            teamColumns={teamColumns}
            initialField={columnsField}
            onRemap={remap}
            onClose={() => setSheet(null)}
          />
          <FilterSheet
            visible={sheet === "filter"}
            headers={headers}
            rows={rawRows}
            mapping={mapping}
            current={filter}
            lastUsedColumn={sheet === "filter" ? getLastFilterColumn(targetListId) : null}
            previewColumns={{ name: nameColumn ?? firstColumn ?? lastColumn, phone: columnFor(mapping, "phonePrimary") }}
            onApply={applyFilter}
            onRemove={() => {
              setFilters([]);
              setSheet(null);
            }}
            onClose={() => setSheet(null)}
          />
        </>
      ) : null}
      <ReviewSheet
        visible={sheet === "review"}
        problems={problems}
        onEdit={editRow}
        onSkip={skipRows}
        onClose={() => setSheet(null)}
      />
    </View>
  );
}

function CardHeader({ title, action, onAction }: { title: string; action: string; onAction: () => void }) {
  return (
    <View style={s.cardHeader}>
      <Text style={s.cardTitle} accessibilityRole="header">
        {title}
      </Text>
      <Pressable onPress={onAction} hitSlop={10} accessibilityRole="button">
        <Text style={s.link}>{action}</Text>
      </Pressable>
    </View>
  );
}

/** "Save to          New list: Monday  ›" */
function SummaryRow({ label, value, onPress }: { label: string; value: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [s.summaryRow, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
    >
      <Text style={s.label}>{label}</Text>
      <Text style={s.summaryValue} numberOfLines={1}>
        {value}
      </Text>
      <Ionicons name="chevron-forward" size={16} color={colors.hudMuted} />
    </Pressable>
  );
}

/** "✓ Phone ← Cell Phone", or "Not matched". */
function FieldLine({ label, column, onPress }: { label: string; column: string | null; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [s.fieldLine, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${column ?? "not matched"}`}
    >
      <Ionicons
        name={column ? "checkmark-circle" : "ellipse-outline"}
        size={16}
        color={column ? colors.neon : colors.hudMuted}
      />
      <Text style={s.fieldText} numberOfLines={1}>
        {label}
        <Text style={s.arrow}> ← </Text>
        {column ? <Text>{column}</Text> : <Text style={s.mutedValue}>Not matched</Text>}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.hudBackground },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.hudBackground },
  content: { padding: spacing.lg, gap: spacing.md },
  capabilityRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  capability: { flex: 1, color: colors.hudMuted, fontSize: 12 },
  // The other ways in: the same pill shape as the main button, without the glow.
  pillSecondary: { height: 48, borderRadius: 24 },

  fileCard: { flexDirection: "row", alignItems: "center", gap: spacing.md, padding: 14 },
  fileIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.neonFaint,
    borderWidth: 1,
    borderColor: colors.neonDim,
  },
  fileName: { color: colors.text, fontSize: 16, fontWeight: "700" },

  card: {
    backgroundColor: colors.hudCard,
    borderWidth: 1,
    borderColor: colors.hudBorder,
    borderRadius: 16,
    padding: 14,
  },
  cardHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 },
  cardTitle: { color: colors.text, fontSize: 16, fontWeight: "700" },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.hudBorder, marginVertical: 2 },

  summaryRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: 10 },
  label: { color: colors.text, fontSize: 15 },
  summaryValue: { flex: 1, textAlign: "right", color: colors.hudMuted, fontSize: 14 },

  fieldLine: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: 5 },
  fieldText: { flex: 1, color: colors.text, fontSize: 14 },
  arrow: { color: colors.hudMuted },

  value: { color: colors.text, fontSize: 14 },
  mutedValue: { color: colors.hudMuted },
  muted: { color: colors.hudMuted, fontSize: 12 },
  link: { color: colors.neon, fontSize: 14, fontWeight: "700" },

  reviewRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.neonDim,
    borderRadius: 16,
    padding: 14,
  },
  reviewText: { flex: 1, color: colors.text, fontSize: 13 },

  footer: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hudBorder,
    backgroundColor: colors.hudBackground,
  },
  /** Still the neon button, outlined rather than filled, while it points elsewhere. */
  blockedButton: { borderColor: colors.neon },
});
