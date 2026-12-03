import { FlatList, Text, TextInput, View } from "react-native";
import { Button } from "@/components/ui";
import { pluralize } from "@/lib/format";
import type { DuplicateStrategy } from "@/lib/imports/types";
import type { ListWithStats } from "@/services/lists";
import { colors, spacing } from "@/theme";
import { Sheet, SheetOption, sheetStyles } from "./Sheet";

export const DUPLICATE_OPTIONS: { value: DuplicateStrategy; label: string; detail: string }[] = [
  { value: "skip", label: "Skip", detail: "Leave out numbers already in the list or repeated in this file." },
  { value: "import", label: "Import anyway", detail: "Bring them in as separate leads, repeats and all." },
  { value: "update", label: "Update existing", detail: "Fill in the existing lead with this file's details." },
];

/** "Save to": a new list, named here, or one that already exists. */
export function SaveToSheet({
  visible,
  lists,
  targetListId,
  newListName,
  onTarget,
  onName,
  onClose,
}: {
  visible: boolean;
  lists: ListWithStats[];
  targetListId: number | null;
  newListName: string;
  onTarget: (listId: number | null) => void;
  onName: (name: string) => void;
  onClose: () => void;
}) {
  const isNew = targetListId === null;
  return (
    <Sheet
      visible={visible}
      title="Save to"
      onClose={onClose}
      footer={
        <Button
          label="Done"
          variant="accent"
          glow
          fullWidth
          onPress={onClose}
          disabled={isNew && !newListName.trim()}
        />
      }
    >
      <FlatList
        data={lists}
        keyExtractor={(list) => String(list.id)}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ marginBottom: spacing.sm }}>
            <SheetOption label="New list" selected={isNew} onPress={() => onTarget(null)} />
            {isNew ? (
              <TextInput
                value={newListName}
                onChangeText={onName}
                placeholder="Name the new list"
                placeholderTextColor={colors.hudMuted}
                style={sheetStyles.input}
                returnKeyType="done"
                accessibilityLabel="New list name"
              />
            ) : null}
            {lists.length > 0 ? <Text style={sheetStyles.caps}>EXISTING LISTS</Text> : null}
          </View>
        }
        renderItem={({ item }) => (
          <SheetOption
            label={item.name}
            detail={pluralize(item.totalLeads, "lead")}
            selected={targetListId === item.id}
            onPress={() => onTarget(item.id)}
          />
        )}
      />
    </Sheet>
  );
}

export function DuplicatesSheet({
  visible,
  strategy,
  onChange,
  onClose,
}: {
  visible: boolean;
  strategy: DuplicateStrategy;
  onChange: (strategy: DuplicateStrategy) => void;
  onClose: () => void;
}) {
  return (
    <Sheet visible={visible} title="Duplicates" onClose={onClose}>
      <View>
        {DUPLICATE_OPTIONS.map((option) => (
          <SheetOption
            key={option.value}
            label={option.label}
            detail={option.detail}
            selected={strategy === option.value}
            onPress={() => {
              onChange(option.value);
              onClose();
            }}
          />
        ))}
      </View>
    </Sheet>
  );
}
