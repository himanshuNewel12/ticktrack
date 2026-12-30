import { Ionicons } from "@expo/vector-icons";
import {
  addDays,
  addMonths,
  endOfMonth,
  endOfWeek,
  format,
  isAfter,
  isBefore,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardHeight } from "@/src/utils/use-keyboard-height";

import { makeStyles, useTheme } from "@/src/theme";
import type { TaskList } from "@/src/types";

export type FilterTab = "Date" | "Assignee" | "Priority";
export type TypeFilter = "all" | "task" | "note";
export type PriorityFilter = "all" | "high" | "medium" | "low" | "none";
export type DateFilter = "all" | "today" | "tomorrow" | "next7" | "overdue" | "nodate" | "custom";

export type FilterConditions = {
  type?: TypeFilter;
  priority: PriorityFilter;
  listId?: string; // 'all' or list ID
  date: DateFilter;
  /** Inclusive due-date range ("yyyy-MM-dd") used when `date` is "custom". */
  dateFrom?: string | null;
  dateTo?: string | null;
  /** Empty or missing = everyone. */
  assigneeIds?: string[];
};

export type FilterPerson = { id: string; name: string; email?: string };

type Props = {
  visible: boolean;
  initialTab?: FilterTab;
  conditions: FilterConditions;
  lists?: TaskList[];
  /** People offered on the Assignee tab. */
  people?: FilterPerson[];
  onClose: () => void;
  /** Called on every change, so the results update while the sheet is open. */
  onApply: (conditions: FilterConditions) => void;
};

const TABS: FilterTab[] = ["Date", "Assignee", "Priority"];
const WEEK_DAYS = ["M", "T", "W", "T", "F", "S", "S"];

const toKey = (d: Date) => format(d, "yyyy-MM-dd");
const fromKey = (k: string) => {
  const [y, m, d] = k.split("-").map(Number);
  return new Date(y, m - 1, d);
};

export function FilterConditionsModal({
  visible,
  initialTab = "Date",
  conditions,
  people = [],
  onClose,
  onApply,
}: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  // Lift the sheet above the keyboard and shrink it so its list stays scrollable.
  const keyboardHeight = useKeyboardHeight();
  const maxModalHeight = Math.round(windowHeight - insets.top - 24 - keyboardHeight);

  const [activeTab, setActiveTab] = useState<FilterTab>(initialTab);
  const [draft, setDraft] = useState<FilterConditions>(conditions);
  const [personQuery, setPersonQuery] = useState("");
  const [month, setMonth] = useState(() => startOfMonth(new Date()));
  const scrollRef = useRef<ScrollView>(null);
  // Custom range calendar: collapsed until tapped, then animates open to its measured height.
  const [rangeOpen, setRangeOpen] = useState(false);
  const [rangeAnim] = useState(() => new Animated.Value(0));
  const [calendarHeight, setCalendarHeight] = useState(0);

  const toggleRange = () => {
    const next = !rangeOpen;
    setRangeOpen(next);
    Animated.timing(rangeAnim, {
      toValue: next ? 1 : 0,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false, // height can't run on the native driver
    }).start(({ finished }) => {
      if (finished && next) scrollRef.current?.scrollToEnd({ animated: true });
    });
  };

  // Seed only when the sheet opens; live updates must not reset the user's place.
  useEffect(() => {
    if (!visible) return;
    setDraft(conditions);
    setActiveTab(initialTab);
    setPersonQuery("");
    setMonth(startOfMonth(conditions.dateFrom ? fromKey(conditions.dateFrom) : new Date()));
    // Reopen already expanded only if a custom range is the active filter.
    const open = conditions.date === "custom";
    setRangeOpen(open);
    rangeAnim.setValue(open ? 1 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const update = (patch: Partial<FilterConditions>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onApply(next);
  };

  const pickPreset = (date: DateFilter) => {
    update({ date, dateFrom: null, dateTo: null });
    onClose();
  };

  // Tap 1 sets the start, tap 2 the end (swapped if earlier); a third tap starts over.
  const pickDay = (day: Date) => {
    const key = toKey(day);
    const { dateFrom, dateTo } = draft;
    if (draft.date !== "custom" || !dateFrom || dateTo) {
      update({ date: "custom", dateFrom: key, dateTo: null });
    } else if (isBefore(day, fromKey(dateFrom))) {
      update({ date: "custom", dateFrom: key, dateTo: dateFrom });
    } else {
      update({ date: "custom", dateTo: key });
    }
  };

  const selectedIds = useMemo(() => draft.assigneeIds ?? [], [draft.assigneeIds]);
  const togglePerson = (id: string) =>
    update({ assigneeIds: selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id] });

  const visiblePeople = useMemo(() => {
    const q = personQuery.trim().toLowerCase();
    const list = q
      ? people.filter((p) => p.name.toLowerCase().includes(q) || (p.email ?? "").toLowerCase().includes(q))
      : people;
    // Selected people first so they're easy to untick.
    return [...list].sort((a, b) => Number(selectedIds.includes(b.id)) - Number(selectedIds.includes(a.id)));
  }, [people, personQuery, selectedIds]);

  const calendarDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
    const end = endOfWeek(endOfMonth(month), { weekStartsOn: 1 });
    const days: Date[] = [];
    for (let d = start; !isAfter(d, end); d = addDays(d, 1)) days.push(d);
    return days;
  }, [month]);

  const rangeFrom = draft.date === "custom" && draft.dateFrom ? fromKey(draft.dateFrom) : null;
  const rangeTo = draft.date === "custom" && draft.dateTo ? fromKey(draft.dateTo) : null;
  const rangeLabel = rangeFrom
    ? `${format(rangeFrom, "d MMM yyyy")}  →  ${rangeTo ? format(rangeTo, "d MMM yyyy") : "pick end date"}`
    : "Tap a start date, then an end date";

  const presets: { key: DateFilter; label: string; icon: React.ReactNode }[] = [
    { key: "all", label: "All", icon: <Ionicons name="folder-outline" size={20} color={colors.onSurface} /> },
    { key: "today", label: "Today", icon: <Ionicons name="sunny-outline" size={20} color="#F59E0B" /> },
    { key: "tomorrow", label: "Tomorrow", icon: <Ionicons name="partly-sunny-outline" size={20} color="#3B82F6" /> },
    { key: "next7", label: "Next 7 Days", icon: <Ionicons name="calendar-outline" size={20} color={colors.brandPrimary} /> },
    { key: "overdue", label: "Overdue", icon: <Ionicons name="alert-circle-outline" size={20} color="#EF4444" /> },
    { key: "nodate", label: "No Date", icon: <Ionicons name="time-outline" size={20} color={colors.muted} /> },
  ];

  const priorities: { key: PriorityFilter; label: string; icon: React.ReactNode }[] = [
    { key: "all", label: "All", icon: <Ionicons name="folder-outline" size={20} color={colors.onSurface} /> },
    { key: "high", label: "High Priority", icon: <Ionicons name="flag" size={20} color="#EF4444" /> },
    { key: "medium", label: "Medium Priority", icon: <Ionicons name="flag" size={20} color="#F59E0B" /> },
    { key: "low", label: "Low Priority", icon: <Ionicons name="flag" size={20} color="#3B82F6" /> },
    { key: "none", label: "No Priority", icon: <Ionicons name="flag-outline" size={20} color={colors.muted} /> },
  ];

  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={[styles.overlay, { paddingBottom: keyboardHeight }]}>
        <Pressable style={styles.backdrop} onPress={onClose} />
        <View style={[styles.modalCard, { maxHeight: maxModalHeight, paddingBottom: keyboardHeight ? 12 : Math.max(insets.bottom, 20) }]}>
          {/* Header */}
          <View style={styles.header}>
            <Pressable testID="filter-modal-close" onPress={onClose} style={styles.headerBtn} hitSlop={12}>
              <Ionicons name="close" size={24} color={colors.onSurface} />
            </Pressable>
            <Text style={styles.headerTitle}>Filter Conditions</Text>
            <Pressable testID="filter-modal-apply" onPress={onClose} style={styles.headerBtn} hitSlop={12}>
              <Ionicons name="checkmark" size={24} color={colors.brandPrimary} />
            </Pressable>
          </View>

          {/* Category Tabs */}
          <View style={styles.tabsRow}>
            {TABS.map((tab) => {
              const isActive = activeTab === tab;
              return (
                <Pressable
                  key={tab}
                  testID={`filter-tab-${tab.toLowerCase()}`}
                  onPress={() => setActiveTab(tab)}
                  style={[styles.tabChip, isActive && styles.tabChipActive]}
                >
                  <Text style={[styles.tabText, isActive && styles.tabTextActive]}>{tab}</Text>
                </Pressable>
              );
            })}
          </View>

          <ScrollView
            ref={scrollRef}
            style={styles.optionsList}
            contentContainerStyle={styles.optionsContainer}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {activeTab === "Date" && (
              <>
                <View style={styles.optionsCard}>
                  {presets.map((p, i) => (
                    <OptionRow
                      key={p.key}
                      icon={p.icon}
                      label={p.label}
                      selected={draft.date === p.key}
                      onSelect={() => pickPreset(p.key)}
                      colors={colors}
                      styles={styles}
                      isLast={i === presets.length - 1}
                    />
                  ))}
                </View>

                {/* Custom date range — a row that smoothly expands into a calendar on tap */}
                <Pressable
                  testID="filter-custom-range-toggle"
                  onPress={toggleRange}
                  style={({ pressed }) => [styles.optionsCard, styles.rangeHeader, pressed && styles.optionPressed]}
                >
                  <View style={styles.optionLeft}>
                    <View style={styles.optionIconWrap}>
                      <Ionicons name="calendar-number-outline" size={20} color={colors.brandPrimary} />
                    </View>
                    <View style={{ flexShrink: 1 }}>
                      <Text style={styles.optionLabel}>Custom range</Text>
                      <Text style={[styles.rangeSubtitle, draft.date === "custom" && styles.rangeTextActive]} numberOfLines={1}>
                        {draft.date === "custom" && rangeFrom ? rangeLabel : "Pick a start and end date"}
                      </Text>
                    </View>
                  </View>
                  {draft.date === "custom" ? (
                    <View style={[styles.checkCircle, { marginRight: 8 }]}>
                      <Ionicons name="checkmark" size={14} color="#FFFFFF" />
                    </View>
                  ) : null}
                  <Animated.View
                    style={{
                      transform: [{ rotate: rangeAnim.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "180deg"] }) }],
                    }}
                  >
                    <Ionicons name="chevron-down" size={18} color={colors.muted} />
                  </Animated.View>
                </Pressable>

                <Animated.View
                  pointerEvents={rangeOpen ? "auto" : "none"}
                  style={{
                    overflow: "hidden",
                    height: rangeAnim.interpolate({ inputRange: [0, 1], outputRange: [0, calendarHeight] }),
                    opacity: rangeAnim,
                  }}
                >
                {/* Absolutely positioned so it can be measured while the wrapper is collapsed. */}
                <View
                  style={styles.calendarMeasure}
                  onLayout={(e) => setCalendarHeight(Math.ceil(e.nativeEvent.layout.height))}
                >
                <View style={[styles.optionsCard, styles.calendarCard]}>
                  <View style={styles.rangeRow}>
                    <Text style={[styles.rangeText, draft.date === "custom" && styles.rangeTextActive]} numberOfLines={1}>
                      {rangeLabel}
                    </Text>
                    {draft.date === "custom" ? (
                      <Pressable testID="filter-range-clear" onPress={() => update({ date: "all", dateFrom: null, dateTo: null })} hitSlop={8}>
                        <Text style={styles.clearText}>Clear</Text>
                      </Pressable>
                    ) : null}
                  </View>

                  <View style={styles.monthRow}>
                    <Pressable testID="filter-month-prev" onPress={() => setMonth((m) => addMonths(m, -1))} hitSlop={10} style={styles.headerBtn}>
                      <Ionicons name="chevron-back" size={20} color={colors.onSurface} />
                    </Pressable>
                    <Text style={styles.monthText}>{format(month, "MMMM yyyy")}</Text>
                    <Pressable testID="filter-month-next" onPress={() => setMonth((m) => addMonths(m, 1))} hitSlop={10} style={styles.headerBtn}>
                      <Ionicons name="chevron-forward" size={20} color={colors.onSurface} />
                    </Pressable>
                  </View>

                  <View style={styles.weekRow}>
                    {WEEK_DAYS.map((d, i) => (
                      <Text key={i} style={styles.weekDay}>{d}</Text>
                    ))}
                  </View>
                  <View style={styles.daysGrid}>
                    {calendarDays.map((day) => {
                      const isStart = rangeFrom ? isSameDay(day, rangeFrom) : false;
                      const isEnd = rangeTo ? isSameDay(day, rangeTo) : false;
                      const inRange = rangeFrom && rangeTo ? isAfter(day, rangeFrom) && isBefore(day, rangeTo) : false;
                      const isToday = isSameDay(day, new Date());
                      const muted = !isSameMonth(day, month);
                      return (
                        <Pressable
                          key={toKey(day)}
                          testID={`filter-day-${toKey(day)}`}
                          onPress={() => pickDay(day)}
                          style={[styles.dayCell, inRange && styles.dayInRange]}
                        >
                          <View style={[styles.dayInner, (isStart || isEnd) && styles.dayEdge, isToday && !(isStart || isEnd) && styles.dayToday]}>
                            <Text
                              style={[
                                styles.dayText,
                                muted && styles.dayTextMuted,
                                (isStart || isEnd) && styles.dayTextEdge,
                              ]}
                            >
                              {format(day, "d")}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
                </View>
                </Animated.View>
              </>
            )}

            {activeTab === "Assignee" && (
              <>
                <View style={styles.personSearch}>
                  <Ionicons name="search" size={16} color={colors.muted} />
                  <TextInput
                    testID="filter-assignee-search"
                    value={personQuery}
                    onChangeText={setPersonQuery}
                    placeholder="Search people"
                    placeholderTextColor={colors.muted}
                    style={styles.personSearchInput}
                    autoCorrect={false}
                  />
                </View>
                <View style={styles.optionsCard}>
                  <OptionRow
                    icon={<Ionicons name="people-outline" size={20} color={colors.onSurface} />}
                    label="Everyone"
                    selected={selectedIds.length === 0}
                    onSelect={() => update({ assigneeIds: [] })}
                    colors={colors}
                    styles={styles}
                    isLast={visiblePeople.length === 0}
                  />
                  {visiblePeople.map((p, i) => (
                    <OptionRow
                      key={p.id}
                      icon={
                        <View style={styles.avatar}>
                          <Text style={styles.avatarText}>{initials(p.name)}</Text>
                        </View>
                      }
                      label={p.name}
                      selected={selectedIds.includes(p.id)}
                      onSelect={() => togglePerson(p.id)}
                      colors={colors}
                      styles={styles}
                      isLast={i === visiblePeople.length - 1}
                    />
                  ))}
                </View>
                {people.length === 0 ? <Text style={styles.hintText}>No assignees found in your tasks yet.</Text> : null}
              </>
            )}

            {activeTab === "Priority" && (
              <View style={styles.optionsCard}>
                {priorities.map((p, i) => (
                  <OptionRow
                    key={p.key}
                    icon={p.icon}
                    label={p.label}
                    selected={draft.priority === p.key}
                    onSelect={() => {
                      update({ priority: p.key });
                      onClose();
                    }}
                    colors={colors}
                    styles={styles}
                    isLast={i === priorities.length - 1}
                  />
                ))}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

function OptionRow({
  icon,
  label,
  selected,
  onSelect,
  colors,
  styles,
  isLast = false,
}: {
  icon: React.ReactNode;
  label: string;
  selected: boolean;
  onSelect: () => void;
  colors: ReturnType<typeof useTheme>["colors"];
  styles: ReturnType<typeof useStyles>;
  isLast?: boolean;
}) {
  return (
    <Pressable
      testID={`filter-option-${label.toLowerCase().replace(/\s+/g, "-")}`}
      onPress={onSelect}
      style={({ pressed }) => [styles.optionRow, !isLast && styles.optionBorder, pressed && styles.optionPressed]}
    >
      <View style={styles.optionLeft}>
        <View style={styles.optionIconWrap}>{icon}</View>
        <Text style={styles.optionLabel} numberOfLines={1}>{label}</Text>
      </View>
      {selected ? (
        <View style={styles.checkCircle}>
          <Ionicons name="checkmark" size={14} color="#FFFFFF" />
        </View>
      ) : null}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.45)",
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  modalCard: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: "88%",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
  },
  headerBtn: {
    padding: 6,
  },
  headerTitle: {
    color: colors.onSurface,
    fontSize: 17,
    fontWeight: "700",
  },
  tabsRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  tabChip: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: "transparent",
  },
  tabChipActive: {
    backgroundColor: colors.brandTertiary,
  },
  tabText: {
    color: colors.muted,
    fontSize: 14,
    fontWeight: "500",
  },
  tabTextActive: {
    color: colors.brandPrimary,
    fontWeight: "700",
  },
  optionsList: {
    flexGrow: 0,
    flexShrink: 1,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  optionsContainer: {
    paddingBottom: 8,
  },
  optionsCard: {
    backgroundColor: colors.surfaceSecondary,
    borderRadius: 16,
    overflow: "hidden",
  },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  optionBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  optionPressed: {
    backgroundColor: colors.surfaceTertiary,
  },
  optionLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    flex: 1,
  },
  optionIconWrap: {
    width: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  optionLabel: {
    color: colors.onSurface,
    fontSize: 15,
    fontWeight: "500",
    flexShrink: 1,
  },
  checkCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.brandPrimary,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionLabel: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 18,
    marginBottom: 8,
    marginLeft: 4,
  },
  calendarCard: {
    padding: 12,
  },
  calendarMeasure: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    paddingTop: 8,
  },
  rangeHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginTop: 14,
  },
  rangeSubtitle: {
    color: colors.muted,
    fontSize: 12,
    marginTop: 2,
  },
  rangeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 6,
  },
  rangeText: {
    color: colors.muted,
    fontSize: 14,
    flex: 1,
  },
  rangeTextActive: {
    color: colors.brandPrimary,
    fontWeight: "700",
  },
  clearText: {
    color: colors.brandPrimary,
    fontSize: 14,
    fontWeight: "600",
  },
  monthRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 4,
  },
  monthText: {
    color: colors.onSurface,
    fontSize: 15,
    fontWeight: "700",
  },
  weekRow: {
    flexDirection: "row",
  },
  weekDay: {
    flex: 1,
    textAlign: "center",
    color: colors.muted,
    fontSize: 12,
    fontWeight: "600",
    paddingVertical: 4,
  },
  daysGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  dayCell: {
    width: `${100 / 7}%`,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  dayInRange: {
    backgroundColor: colors.brandTertiary,
  },
  dayInner: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  dayEdge: {
    backgroundColor: colors.brandPrimary,
  },
  dayToday: {
    borderWidth: 1,
    borderColor: colors.brandPrimary,
  },
  dayText: {
    color: colors.onSurface,
    fontSize: 14,
  },
  dayTextMuted: {
    color: colors.muted,
    opacity: 0.5,
  },
  dayTextEdge: {
    color: colors.onBrandPrimary,
    fontWeight: "700",
  },
  personSearch: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.surfaceSecondary,
    borderRadius: 12,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  personSearchInput: {
    flex: 1,
    color: colors.onSurface,
    fontSize: 15,
    paddingVertical: 10,
  },
  avatar: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.brandTertiary,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: {
    color: colors.brandPrimary,
    fontSize: 11,
    fontWeight: "700",
  },
  hintText: {
    color: colors.muted,
    fontSize: 13,
    textAlign: "center",
    marginTop: 12,
  },
}));
