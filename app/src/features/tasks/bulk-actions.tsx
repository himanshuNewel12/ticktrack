import { ActivityIndicator, Alert, Pressable, Text, View } from "react-native";

import type { Task } from "@/src/types";
import type { useTheme } from "@/src/theme";
import { Ionicons } from "./shared";
import type { useStyles } from "./styles";

/** Runs `fn` over `items`, a few at a time, and reports how many succeeded. Never throws. */
export async function runBulk<T>(items: T[], fn: (item: T) => Promise<unknown>, concurrency = 3) {
  let ok = 0;
  const failed: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
        ok++;
      } catch {
        failed.push(item);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return { ok, failed };
}

/** Summary alert after a bulk run, only when something failed (success is visible in the list). */
export function reportBulkResult(action: string, result: { ok: number; failed: Task[] }) {
  if (!result.failed.length) return;
  const names = result.failed.slice(0, 3).map((t) => `• ${t.title}`).join("\n");
  const more = result.failed.length > 3 ? `\n…and ${result.failed.length - 3} more` : "";
  Alert.alert(
    `${result.failed.length} ${result.failed.length === 1 ? "task" : "tasks"} not ${action}`,
    `${result.ok ? `${result.ok} done. ` : ""}These could not be ${action} (you may not have permission, or you're offline):\n${names}${more}`,
  );
}

type HeaderProps = {
  count: number;
  allSelected: boolean;
  onCancel: () => void;
  onSelectAll: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
};

type BarProps = {
  count: number;
  busy: boolean;
  onComplete: () => void;
  onReschedule: () => void;
  onReassign: () => void;
  onDelete: () => void;
  bottomInset: number;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
};

/** Header strip ("3 selected · Select all · Cancel") shown while picking tasks. */
export function SelectionHeader({ count, allSelected, onCancel, onSelectAll, styles, colors }: HeaderProps) {
  return (
    <View style={styles.selectionHeader} testID="selection-header">
      <Pressable onPress={onCancel} hitSlop={10} accessibilityLabel="Cancel selection" testID="selection-cancel">
        <Ionicons name="close" size={22} color={colors.onSurface} />
      </Pressable>
      <Text style={styles.selectionHeaderText}>{count} selected</Text>
      <Pressable onPress={onSelectAll} hitSlop={10} testID="selection-select-all">
        <Text style={styles.selectionHeaderAction}>{allSelected ? "Clear all" : "Select all"}</Text>
      </Pressable>
    </View>
  );
}

/** Floating action bar for the selected tasks. */
export function BulkActionBar({ count, busy, onComplete, onReschedule, onReassign, onDelete, bottomInset, styles, colors }: BarProps) {
  const disabled = busy || count === 0;
  const common = { disabled, styles, colors };
  return (
    <View style={[styles.bulkBar, { bottom: bottomInset }]} testID="bulk-action-bar">
      {busy ? (
        <View style={styles.bulkBusy}>
          <ActivityIndicator color={colors.brandPrimary} />
          <Text style={styles.bulkActionText}>Updating {count} {count === 1 ? "task" : "tasks"}…</Text>
        </View>
      ) : (
        <>
          <BulkAction {...common} testID="bulk-complete" icon="checkmark-done-outline" label="Complete" onPress={onComplete} />
          <BulkAction {...common} testID="bulk-reschedule" icon="calendar-outline" label="Reschedule" onPress={onReschedule} />
          <BulkAction {...common} testID="bulk-reassign" icon="person-add-outline" label="Reassign" onPress={onReassign} />
          <BulkAction {...common} testID="bulk-delete" icon="trash-outline" label="Delete" onPress={onDelete} tone="danger" />
        </>
      )}
    </View>
  );
}

function BulkAction({ icon, label, onPress, tone, testID, disabled, styles, colors }: {
  icon: string;
  label: string;
  onPress: () => void;
  tone?: "danger";
  testID: string;
  disabled: boolean;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.bulkAction, disabled && { opacity: 0.4 }, pressed && styles.rowPressed]}
    >
      <Ionicons name={icon} size={20} color={tone === "danger" ? colors.error : colors.onSurface} />
      <Text style={[styles.bulkActionText, tone === "danger" && { color: colors.error }]}>{label}</Text>
    </Pressable>
  );
}
