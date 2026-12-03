import { Ionicons } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Badge,
  Body,
  Button,
  Card,
  Divider,
  EmptyState,
  Input,
  Label,
  SectionHeader,
  Stat,
} from "@/components/ui";
import { analyzeRows, summarize, type AnalyzedRow } from "@/lib/imports/analyze";
import { countCities, includedRows } from "@/lib/imports/cities";
import { looksLikeInitials } from "@/lib/imports/coworkers";
import {
  applyMapping,
  detectMapping,
  FIELD_LABELS,
  LEAD_FIELDS,
  type ColumnMapping,
  type LeadField,
} from "@/lib/imports/mapping";
import {
  assertSupportedSpreadsheet,
  extensionOf,
  ImportParseError,
  isImage,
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
import { getSuppressedSet } from "@/services/suppression";
import { colors, radius, spacing } from "@/theme";

/**
 * Import: pick a file or photograph a lead sheet, correct the mapping, edit the
 * preview, then commit. Nothing reaches the database until the last step, and
 * every rejected row is shown with its reason.
 */

type Source =
  | { kind: "spreadsheet"; filename: string; sheet: ParsedSheet }
  | { kind: "image"; filename: string };

/**
 * How many rows the editable preview draws.
 *
 * Every row renders three text inputs, and this list sits inside a plain
 * ScrollView, so nothing is recycled — a few thousand rows is tens of
 * thousands of live inputs and the screen stops responding while they mount.
 * The cap is a display limit only: `rows` is imported in full.
 */
const PREVIEW_LIMIT = 100;

/** City chips drawn at once; the search box reaches the rest. */
const CITY_CHIP_LIMIT = 120;

const STATUS_META: Record<AnalyzedRow["status"], { label: string; color: string }> = {
  valid: { label: "Ready", color: colors.success },
  invalid: { label: "Invalid", color: colors.danger },
  duplicate: { label: "Duplicate", color: colors.warning },
  suppressed: { label: "Blocked", color: colors.danger },
};

export default function ImportScreen() {
  const insets = useSafeAreaInsets();
  const { data: lists } = useQuery(() => listsWithStats());

  const [busy, setBusy] = useState<string | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [rows, setRows] = useState<ImportRowInput[]>([]);
  const [ocrReady, setOcrReady] = useState(false);

  const [targetListId, setTargetListId] = useState<number | null>(null);
  const [newListName, setNewListName] = useState("");
  const [strategy, setStrategy] = useState<DuplicateStrategy>("skip");

  /** Cities picked for import. Nothing is selected until the user chooses. */
  const [selectedCities, setSelectedCities] = useState<Set<string>>(new Set());
  const [citySearch, setCitySearch] = useState("");

  useEffect(() => {
    void isOcrConfigured().then(setOcrReady);
  }, []);

  /* ------------------------------------------------------------ analysis -- */

  const cityCounts = useMemo(() => countCities(rows), [rows]);

  /**
   * Columns headed by somebody's initials that no lead field claimed.
   *
   * Shown before committing because this is the moment it can still be fixed:
   * a colleague column that is not listed here will not be imported, and
   * finding that out on the dialer afterwards means re-importing.
   */
  const teamColumns = useMemo(() => {
    if (!source || source.kind !== "spreadsheet") return [];
    return source.sheet.headers.filter((header) => !mapping[header] && looksLikeInitials(header));
  }, [source, mapping]);

  /** There is only a choice to make when the file holds more than one city. */
  const cityChoice = cityCounts.length > 1;

  const included = useMemo(
    () => includedRows(rows, cityChoice ? selectedCities : null),
    [rows, cityChoice, selectedCities],
  );

  const analysis = useMemo(() => {
    if (included.length === 0) return null;
    const analyzed = analyzeRows(
      included.map((entry) => entry.row),
      {
        existingPhones: targetListId ? phoneIndexForList(targetListId) : new Map(),
        suppressedPhones: getSuppressedSet(),
      },
    );
    return { rows: analyzed, summary: summarize(analyzed) };
  }, [included, targetListId]);

  /** Cities offered as chips: narrowed by the search box, then capped. */
  const cityChips = useMemo(() => {
    const term = citySearch.trim().toLowerCase();
    const matched = term
      ? cityCounts.filter(([name]) => name.toLowerCase().includes(term))
      : cityCounts;
    return { shown: matched.slice(0, CITY_CHIP_LIMIT), total: matched.length };
  }, [cityCounts, citySearch]);

  function toggleCity(name: string) {
    setSelectedCities((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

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

      let sheet: ParsedSheet;
      if (ext === ".xlsx" || ext === ".xlsm") {
        const bytes = await file.bytes();
        trace("bytes read", { bytes: bytes.length });
        sheet = await parseXlsxBytes(bytes);
      } else {
        const text = await file.text();
        trace("text read", { chars: text.length });
        sheet = parseCsvText(text);
      }
      trace("parsed", { headers: sheet.headers.length, rows: sheet.rows.length });

      const detected = detectMapping(sheet.headers, sheet.rows);
      trace("mapping detected", { mapped: Object.values(detected).filter(Boolean).length });

      const mapped = applyMapping(sheet.rows, detected);
      trace("mapping applied", { rows: mapped.length });

      setSource({ kind: "spreadsheet", filename: asset.name, sheet });
      setMapping(detected);
      setRows(mapped);
      if (!newListName) setNewListName(asset.name.replace(/\.[^.]+$/, "").slice(0, 60));
      trace("state set — handing off to render");

      if (sheet.truncated) {
        Alert.alert(
          "Large file",
          `This sheet holds more rows than can be read on a phone, so the first ${mapped.length.toLocaleString()} were taken. Split the file if you need the rest.`,
        );
      } else if (!Object.values(detected).includes("phonePrimary")) {
        Alert.alert("No phone column found", "Pick the column that holds the phone number below.");
      }
    } catch (error) {
      trace("failed", { error: error instanceof Error ? error.message : String(error) });
      const message =
        error instanceof ImportParseError ? error.message : "Could not read that file.";
      Alert.alert("Import failed", message);
    } finally {
      setBusy(null);
      trace("spinner cleared");
    }
  }, [newListName]);

  /**
   * Fires after the preview has actually been committed to the screen. If the
   * trace above ends at "spinner cleared" and this never prints, the work that
   * is hanging is the render itself, not the parsing.
   */
  useEffect(() => {
    if (rows.length === 0) return;
    console.log(
      `[import] render committed rows=${rows.length} included=${included.length} previewed=${Math.min(included.length, PREVIEW_LIMIT)}` +
        `${source?.kind === "spreadsheet" ? ` headers=${source.sheet.headers.length}` : ""}`,
    );
  }, [rows, included, source]);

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
        const extracted = await extractLeadsFromImage(
          asset.base64!,
          asset.mimeType ?? "image/jpeg",
        );
        setSource({ kind: "image", filename: asset.fileName ?? "photo" });
        setMapping({});
        setRows(extracted.rows.length > 0 ? extracted.rows : [{ ...EMPTY_IMPORT_ROW }]);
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
    // The city column may have just moved, so the old selection no longer
    // refers to anything.
    setSelectedCities(new Set());
  }

  function editRow(index: number, field: keyof ImportRowInput, value: string) {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  }

  function removeRow(index: number) {
    setRows((current) => current.filter((_, i) => i !== index));
  }

  function reset() {
    setSource(null);
    setRows([]);
    setMapping({});
    setSelectedCities(new Set());
    setCitySearch("");
  }

  /* ------------------------------------------------------------ commit --- */

  const importable =
    (analysis?.summary.valid ?? 0) +
    (strategy !== "skip" ? (analysis?.summary.duplicates ?? 0) : 0);

  function commit() {
    if (!targetListId && !newListName.trim()) {
      Alert.alert("Name the list", "Give the new list a name, or choose an existing one.");
      return;
    }

    const result = commitImport({
      listId: targetListId ?? undefined,
      newListName: targetListId ? undefined : newListName.trim(),
      sourceType: source?.kind === "image" ? "image" : extensionOf(source?.filename ?? "") === ".csv" ? "csv" : "xlsx",
      originalFilename: source?.filename,
      duplicateStrategy: strategy,
      rows: included.map((entry) => entry.row),
    });

    const parts = [`${result.imported} imported`];
    if (result.updated) parts.push(`${result.updated} updated`);
    if (result.skipped) parts.push(`${result.skipped} skipped`);

    reset();

    // Both paths leave this screen: the rows are in the database now, so there
    // is nothing here left to act on. "Done" lands on Lists, where the import
    // actually shows up — `useQuery` re-reads on focus, so it is already
    // current by the time the screen appears.
    Alert.alert("Import complete", parts.join(" · "), [
      { text: "Open list", onPress: () => router.push(`/list/${result.listId}`) },
      { text: "Done", style: "cancel", onPress: () => router.navigate("/") },
    ]);
  }

  /* ------------------------------------------------------------ render --- */

  if (busy) {
    return (
      <View style={s.center}>
        <ActivityIndicator color={colors.primary} />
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
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + spacing.xxl }}>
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
                  <Ionicons name="checkmark-circle" size={15} color={colors.success} />
                  <Body muted style={{ fontSize: 12, flex: 1 }}>
                    CSV and XLSX always work — no setup.
                  </Body>
                </View>
                <View style={s.capabilityRow}>
                  <Ionicons
                    name={ocrReady ? "checkmark-circle" : "alert-circle"}
                    size={15}
                    color={ocrReady ? colors.success : colors.warning}
                  />
                  <Body muted style={{ fontSize: 12, flex: 1 }}>
                    {ocrReady
                      ? "Picture import is ready."
                      : "Picture import needs a Claude API key — add one in Settings."}
                  </Body>
                </View>
              </View>
            </View>
          }
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.xxl }}
      keyboardShouldPersistTaps="handled"
    >
      {/* File + destination */}
      <Card style={{ padding: spacing.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
          <Ionicons
            name={source.kind === "image" ? "image" : "document-text"}
            size={18}
            color={colors.textMuted}
          />
          <View style={{ flex: 1 }}>
            <Body style={{ fontSize: 14, fontWeight: "600" }} numberOfLines={1}>
              {source.filename}
            </Body>
            <Body faint style={{ fontSize: 11 }}>
              {rows.length} rows
              {source.kind === "spreadsheet" && source.sheet.sheetName
                ? ` · ${source.sheet.sheetName}`
                : ""}
            </Body>
          </View>
          <Pressable onPress={reset} hitSlop={10}>
            <Ionicons name="close-circle" size={20} color={colors.textFaint} />
          </Pressable>
        </View>

        <Divider style={{ marginVertical: spacing.md }} />

        <Label>Import into</Label>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: spacing.xs }}>
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Chip label="New list" active={targetListId === null} onPress={() => setTargetListId(null)} />
            {lists.map((list) => (
              <Chip
                key={list.id}
                label={list.name}
                active={targetListId === list.id}
                onPress={() => setTargetListId(list.id)}
              />
            ))}
          </View>
        </ScrollView>

        {targetListId === null ? (
          <Input
            value={newListName}
            onChangeText={setNewListName}
            placeholder="New list name"
            style={{ marginTop: spacing.sm }}
          />
        ) : null}

        <Label style={{ marginTop: spacing.md }}>Duplicates</Label>
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs }}>
          <Chip label="Skip" active={strategy === "skip"} onPress={() => setStrategy("skip")} />
          <Chip label="Import anyway" active={strategy === "import"} onPress={() => setStrategy("import")} />
          <Chip label="Update existing" active={strategy === "update"} onPress={() => setStrategy("update")} />
        </View>
      </Card>

      {/* Column mapping */}
      {source.kind === "spreadsheet" ? (
        <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
          <SectionHeader>Column mapping</SectionHeader>
          <Body muted style={{ fontSize: 12, marginBottom: spacing.sm }}>
            Detected automatically — tap any column to change it.
          </Body>

          {/* What will be kept as team notes, so a missing column is caught
            * here rather than discovered on the dialer. */}
          <View style={s.teamRow}>
            <Ionicons
              name={teamColumns.length > 0 ? "people" : "people-outline"}
              size={14}
              color={teamColumns.length > 0 ? colors.success : colors.textFaint}
            />
            <Body faint style={{ fontSize: 12, flex: 1 }}>
              {teamColumns.length > 0
                ? `Team notes kept from: ${teamColumns.join(", ")}`
                : "No colleague columns found. Those are columns headed by initials, like AR or DW."}
            </Body>
          </View>

          {source.sheet.headers.map((header) => (
            <View key={header} style={s.mapRow}>
              <Body style={{ flex: 1, fontSize: 13 }} numberOfLines={1}>
                {header}
              </Body>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1.4 }}>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <Chip small label="Ignore" active={!mapping[header]} onPress={() => remap(header, "")} />
                  {LEAD_FIELDS.map((field) => (
                    <Chip
                      key={field}
                      small
                      label={FIELD_LABELS[field]}
                      active={mapping[header] === field}
                      onPress={() => remap(header, field)}
                    />
                  ))}
                </View>
              </ScrollView>
            </View>
          ))}
        </Card>
      ) : null}

      {/* City filter
        *
        * A regional list usually arrives as one big export, and only part of it
        * is worth dialling. Filtering here rather than after the import keeps
        * the unwanted rows out of the database entirely.
        */}
      {cityCounts.length > 1 ? (
        <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
          <SectionHeader
            right={
              <View style={{ flexDirection: "row", gap: spacing.md }}>
                <Pressable
                  onPress={() => setSelectedCities(new Set(cityCounts.map(([name]) => name)))}
                  hitSlop={8}
                >
                  <Body style={s.cityAction}>Select all</Body>
                </Pressable>
                {selectedCities.size > 0 ? (
                  <Pressable onPress={() => setSelectedCities(new Set())} hitSlop={8}>
                    <Body style={s.cityAction}>Clear</Body>
                  </Pressable>
                ) : null}
              </View>
            }
          >
            Cities
          </SectionHeader>
          <Body
            muted={selectedCities.size > 0}
            style={{
              fontSize: 12,
              marginBottom: spacing.sm,
              color: selectedCities.size === 0 ? colors.warning : undefined,
            }}
          >
            {selectedCities.size === 0
              ? `Tap the cities you want. Nothing is imported until you pick at least one of the ${cityCounts.length.toLocaleString()}.`
              : `${selectedCities.size.toLocaleString()} of ${cityCounts.length.toLocaleString()} cities · ${included.length.toLocaleString()} of ${rows.length.toLocaleString()} rows.`}
          </Body>

          {cityCounts.length > 12 ? (
            <Input
              value={citySearch}
              onChangeText={setCitySearch}
              placeholder="Find a city"
              autoCapitalize="words"
              autoCorrect={false}
              style={{ marginBottom: spacing.sm }}
            />
          ) : null}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
            {cityChips.shown.map(([name, count]) => (
              <Chip
                key={name || "__no_city__"}
                small
                label={`${name || "No city"} · ${count.toLocaleString()}`}
                active={selectedCities.has(name)}
                onPress={() => toggleCity(name)}
              />
            ))}
          </View>

          {cityChips.total > cityChips.shown.length ? (
            <Body faint style={{ fontSize: 12, marginTop: spacing.sm }}>
              {(cityChips.total - cityChips.shown.length).toLocaleString()} more — search to narrow
              the list.
            </Body>
          ) : null}

          {cityChips.total === 0 ? (
            <Body faint style={{ fontSize: 12 }}>
              No city matches “{citySearch.trim()}”.
            </Body>
          ) : null}
        </Card>
      ) : null}

      {/* Summary */}
      {analysis ? (
        <View style={{ flexDirection: "row", gap: spacing.sm, marginTop: spacing.md }}>
          <Stat label="Rows" value={analysis.summary.rowsDetected} />
          <Stat label="Valid" value={analysis.summary.valid} tone="success" />
          <Stat
            label="Issues"
            value={analysis.summary.invalid + analysis.summary.suppressed}
            tone={analysis.summary.invalid + analysis.summary.suppressed ? "danger" : undefined}
          />
          <Stat
            label="Dupes"
            value={analysis.summary.duplicates}
            tone={analysis.summary.duplicates ? "warning" : undefined}
          />
        </View>
      ) : null}

      {/* Commit
        *
        * Sits above the preview rather than after it: a real import runs to
        * hundreds of rows, and burying the button under all of them meant
        * scrolling the whole file to finish. The summary counts directly above
        * are what the decision actually rests on — the preview below is for
        * correcting rows, which is optional.
        */}
      <Button
        label={
          cityChoice && selectedCities.size === 0
            ? "Select a city to import"
            : `Import ${importable.toLocaleString()} lead${importable === 1 ? "" : "s"}`
        }
        icon="download"
        onPress={commit}
        disabled={importable === 0}
        size="lg"
        fullWidth
        style={{ marginTop: spacing.md }}
      />
      {analysis && analysis.summary.suppressed > 0 ? (
        <Body faint style={{ fontSize: 12, marginTop: spacing.sm, textAlign: "center" }}>
          {analysis.summary.suppressed} number(s) are on your Do Not Call list and will never be
          imported.
        </Body>
      ) : null}

      {/* Editable preview */}
      <Card style={{ padding: spacing.md, marginTop: spacing.md }}>
        <SectionHeader
          right={
            <Pressable onPress={() => setRows((r) => [...r, { ...EMPTY_IMPORT_ROW }])} hitSlop={10}>
              <Ionicons name="add" size={20} color={colors.primary} />
            </Pressable>
          }
        >
          Review and correct
        </SectionHeader>

        {included.slice(0, PREVIEW_LIMIT).map((entry, position) => {
          const { row, index } = entry;
          const analyzed = analysis?.rows[position];
          const meta = analyzed ? STATUS_META[analyzed.status] : null;

          return (
            <View key={index} style={s.previewRow}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                {meta ? <Badge label={meta.label} fg={meta.color} bg={colors.surfaceMuted} /> : null}
                <Body faint style={{ fontSize: 11, flex: 1 }} numberOfLines={1}>
                  {analyzed?.message ?? analyzed?.phoneE164 ?? ""}
                </Body>
                <Pressable onPress={() => removeRow(index)} hitSlop={10}>
                  <Ionicons name="trash-outline" size={15} color={colors.textFaint} />
                </Pressable>
              </View>

              <Input
                value={row.fullName}
                onChangeText={(v) => editRow(index, "fullName", v)}
                placeholder="Name"
                style={s.previewInput}
              />
              <Input
                value={row.phonePrimary}
                onChangeText={(v) => editRow(index, "phonePrimary", v)}
                placeholder="Phone"
                keyboardType="phone-pad"
                style={s.previewInput}
              />
              {/* City rather than company: it is the field the import is
                * filtered on, so a blank or misspelt one is worth catching
                * here, and a correction re-groups the chips above. */}
              <Input
                value={row.city}
                onChangeText={(v) => editRow(index, "city", v)}
                placeholder="City"
                autoCapitalize="words"
                style={s.previewInput}
              />
            </View>
          );
        })}

        {included.length > PREVIEW_LIMIT ? (
          <Body faint style={{ fontSize: 12, marginTop: spacing.md, textAlign: "center" }}>
            Showing the first {PREVIEW_LIMIT} of {included.length.toLocaleString()} rows. All
            {" "}
            {included.length.toLocaleString()} will be imported — the counts above cover every
            selected row.
          </Body>
        ) : null}

        {included.length === 0 ? (
          <EmptyState
            title={rows.length === 0 ? "No rows left" : "No cities selected"}
            description={
              rows.length === 0
                ? "Add one, or start over with another file."
                : "Pick the cities you want in the Cities section above."
            }
          />
        ) : null}
      </Card>
    </ScrollView>
  );
}

function Chip({
  label,
  active,
  onPress,
  small,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  small?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[
        s.chip,
        small && { paddingHorizontal: 8, paddingVertical: 4 },
        active && { backgroundColor: colors.primary, borderColor: "transparent" },
      ]}
    >
      <Body
        style={{
          fontSize: small ? 11 : 13,
          fontWeight: "600",
          color: active ? colors.onPrimary : colors.textMuted,
        }}
      >
        {label}
      </Body>
    </Pressable>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.background },
  capabilityRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  // The other ways in: the same pill shape as the main button, without the glow.
  pillSecondary: { height: 48, borderRadius: 24 },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  teamRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    marginBottom: spacing.xs,
  },
  mapRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: 6 },
  previewRow: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
    marginTop: spacing.sm,
    gap: 6,
  },
  previewInput: { paddingVertical: 7, fontSize: 14 },
  cityAction: { fontSize: 12, fontWeight: "600", color: colors.primary },
});
