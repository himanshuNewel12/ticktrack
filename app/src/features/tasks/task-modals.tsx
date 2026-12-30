import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View, Switch, TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/src/theme";
import { useKeyboardHeight } from "@/src/utils/use-keyboard-height";
import { Ionicons } from "./shared";
import { useStyles } from "./styles";

export function EmployeeSearchModal(props: {
  visible: boolean;
  onClose: () => void;
  employees: { id: string; name: string; count: number }[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  totalCount: number;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const { visible, onClose, employees, selectedId, onSelect, totalCount, styles, colors } = props;
  const [query, setQuery] = useState("");
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();

  useEffect(() => {
    if (visible) {
      setQuery("");
    }
  }, [visible]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter((e) => e.name.toLowerCase().includes(q));
  }, [employees, query]);

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable
        onPress={onClose}
        style={[
          styles.modalBackdrop,
          // Sit just above the keyboard, and stay clear of the status bar when space is tight.
          keyboardHeight > 0 && { justifyContent: "flex-end", paddingTop: insets.top + 12, paddingBottom: keyboardHeight + 16 },
        ]}
      >
        <Pressable onPress={() => {}} style={[styles.modalCard, { maxHeight: 520, flexShrink: 1 }]}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Filter by Employee</Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={20} color={colors.muted} />
            </Pressable>
          </View>

          {/* Search Box */}
          <View style={styles.modalSearchBox}>
            <Ionicons name="search" size={16} color={colors.muted} />
            <TextInput
              autoFocus
              value={query}
              onChangeText={setQuery}
              placeholder="Search employee name..."
              placeholderTextColor={colors.muted}
              style={styles.modalSearchInput}
              returnKeyType="search"
            />
            {query ? (
              <Pressable onPress={() => setQuery("")} hitSlop={6}>
                <Ionicons name="close-circle" size={16} color={colors.muted} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView style={{ maxHeight: 340 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {/* All Others option */}
            {!query ? (
              <Pressable
                onPress={() => {
                  onSelect(null);
                  onClose();
                }}
                style={styles.modalOptionRow}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                  <Ionicons name="people-outline" size={16} color={!selectedId ? colors.brandPrimary : colors.muted} />
                  <Text style={[styles.modalOptionText, !selectedId && styles.modalOptionTextActive, { flex: 1 }]}>
                    All Others
                  </Text>
                  <Text style={{ fontSize: 12, color: colors.muted, fontWeight: "600", marginRight: 6 }}>
                    {totalCount} tasks
                  </Text>
                </View>
                {!selectedId ? (
                  <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />
                ) : null}
              </Pressable>
            ) : null}

            {/* Filtered employee list */}
            {filtered.map((emp) => {
              const isSelected = selectedId === emp.id;
              return (
                <Pressable
                  key={emp.id}
                  onPress={() => {
                    onSelect(emp.id);
                    onClose();
                  }}
                  style={styles.modalOptionRow}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                    <Ionicons name="person-outline" size={15} color={isSelected ? colors.brandPrimary : colors.muted} />
                    <Text style={[styles.modalOptionText, isSelected && styles.modalOptionTextActive, { flex: 1 }]} numberOfLines={1}>
                      {emp.name}
                    </Text>
                    <Text style={{ fontSize: 12, color: colors.muted, fontWeight: "600", marginRight: 6 }}>
                      {emp.count} {emp.count === 1 ? "task" : "tasks"}
                    </Text>
                  </View>
                  {isSelected ? (
                    <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />
                  ) : null}
                </Pressable>
              );
            })}

            {filtered.length === 0 ? (
              <View style={{ paddingVertical: 24, alignItems: "center" }}>
                <Text style={{ color: colors.muted, fontSize: 14 }}>No employees found</Text>
              </View>
            ) : null}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function TaskFilterModal(props: {
  visible: boolean;
  filterPriority: string;
  setFilterPriority: (p: string) => void;
  filterAssignee: string;
  setFilterAssignee: (a: string) => void;
  assignees: { id: string; name: string; count?: number }[];
  onClose: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const { visible, filterPriority, setFilterPriority, filterAssignee, setFilterAssignee, assignees, onClose, styles, colors } = props;
  const [tempPriority, setTempPriority] = useState(filterPriority);
  const [tempAssignee, setTempAssignee] = useState(filterAssignee);

  useEffect(() => {
    if (visible) {
      setTempPriority(filterPriority);
      setTempAssignee(filterAssignee);
    }
  }, [visible, filterPriority, filterAssignee]);

  const priorities = [
    { key: "all", label: "All Priorities" },
    { key: "critical", label: "🔴 Critical" },
    { key: "high", label: "🔴 High" },
    { key: "medium", label: "🟡 Medium" },
    { key: "low", label: "🔵 Low" },
    { key: "none", label: "⚪ No Priority" },
  ];

  const handleApply = () => {
    setFilterPriority(tempPriority);
    setFilterAssignee(tempAssignee);
    onClose();
  };

  const handleReset = () => {
    setTempPriority("all");
    setTempAssignee("all");
    setFilterPriority("all");
    setFilterAssignee("all");
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable onPress={onClose} style={styles.modalBackdrop}>
        <Pressable onPress={() => {}} style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Filter Tasks by Priority</Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={20} color={colors.muted} />
            </Pressable>
          </View>

          <ScrollView style={{ maxHeight: 220 }} showsVerticalScrollIndicator={false}>
            {priorities.map((item) => (
              <Pressable
                key={item.key}
                onPress={() => setTempPriority(item.key)}
                style={styles.modalOptionRow}
              >
                <Text style={[styles.modalOptionText, tempPriority === item.key && styles.modalOptionTextActive]}>
                  {item.label}
                </Text>
                {tempPriority === item.key ? (
                  <Ionicons name="checkmark" size={18} color={colors.brandPrimary} />
                ) : null}
              </Pressable>
            ))}

          </ScrollView>

          <View style={styles.modalActions}>
            <Pressable onPress={handleReset} style={styles.modalButton}>
              <Text style={styles.modalButtonText}>Reset</Text>
            </Pressable>
            <Pressable onPress={handleApply} style={[styles.modalButton, styles.modalButtonPrimary]}>
              <Text style={styles.modalButtonPrimaryText}>Apply</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function TaskViewOptionsModal(props: {
  visible: boolean;
  showCompletedSection: boolean;
  setShowCompletedSection: (v: boolean) => void;
  showDetails: boolean;
  setShowDetails: (v: boolean) => void;
  showTime: boolean;
  setShowTime: (v: boolean) => void;
  onClose: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const { visible, showCompletedSection, setShowCompletedSection, showDetails, setShowDetails, showTime, setShowTime, onClose, styles, colors } = props;

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable onPress={onClose} style={styles.modalBackdrop}>
        <Pressable onPress={() => {}} style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>View Options</Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={20} color={colors.muted} />
            </Pressable>
          </View>

          <View style={styles.modalOptionRow}>
            <View style={styles.modalOptionLeft}>
              <Ionicons name="checkmark-done-outline" size={20} color={colors.brandPrimary} />
              <Text style={styles.modalOptionText}>Show Completed Section</Text>
            </View>
            <Switch
              value={showCompletedSection}
              onValueChange={setShowCompletedSection}
              trackColor={{ false: colors.border, true: colors.brandPrimary }}
            />
          </View>

          <View style={styles.modalOptionRow}>
            <View style={styles.modalOptionLeft}>
              <Ionicons name="person-outline" size={20} color={colors.brandPrimary} />
              <Text style={styles.modalOptionText}>Show Assignee & List</Text>
            </View>
            <Switch
              value={showDetails}
              onValueChange={setShowDetails}
              trackColor={{ false: colors.border, true: colors.brandPrimary }}
            />
          </View>

          <View style={[styles.modalOptionRow, { borderBottomWidth: 0 }]}>
            <View style={styles.modalOptionLeft}>
              <Ionicons name="time-outline" size={20} color={colors.brandPrimary} />
              <Text style={styles.modalOptionText}>Show Date & Alarm</Text>
            </View>
            <Switch
              value={showTime}
              onValueChange={setShowTime}
              trackColor={{ false: colors.border, true: colors.brandPrimary }}
            />
          </View>

          <View style={styles.modalActions}>
            <Pressable onPress={onClose} style={[styles.modalButton, styles.modalButtonPrimary]}>
              <Text style={styles.modalButtonPrimaryText}>Done</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function TaskArrangeModal(props: {
  visible: boolean;
  arrangeBy: "due_date" | "priority" | "title" | "created";
  setArrangeBy: (v: "due_date" | "priority" | "title" | "created") => void;
  onClose: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const { visible, arrangeBy, setArrangeBy, onClose, styles, colors } = props;

  const options: { key: "due_date" | "priority" | "title" | "created"; label: string; icon: string }[] = [
    { key: "due_date", label: "By Due Date", icon: "calendar-outline" },
    { key: "priority", label: "By Priority (High to Low)", icon: "alert-circle-outline" },
    { key: "title", label: "By Title (A - Z)", icon: "text-outline" },
    { key: "created", label: "By Creation Time (Newest)", icon: "time-outline" },
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable onPress={onClose} style={styles.modalBackdrop}>
        <Pressable onPress={() => {}} style={styles.modalCard}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Arrange Tasks</Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={20} color={colors.muted} />
            </Pressable>
          </View>

          {options.map((opt, idx) => (
            <Pressable
              key={opt.key}
              onPress={() => {
                setArrangeBy(opt.key);
                onClose();
              }}
              style={[styles.modalOptionRow, idx === options.length - 1 && { borderBottomWidth: 0 }]}
            >
              <View style={styles.modalOptionLeft}>
                <Ionicons name={opt.icon as never} size={18} color={arrangeBy === opt.key ? colors.brandPrimary : colors.muted} />
                <Text style={[styles.modalOptionText, arrangeBy === opt.key && styles.modalOptionTextActive]}>
                  {opt.label}
                </Text>
              </View>
              {arrangeBy === opt.key ? (
                <Ionicons name="checkmark-circle" size={18} color={colors.brandPrimary} />
              ) : null}
            </Pressable>
          ))}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

