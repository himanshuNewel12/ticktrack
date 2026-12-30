import { Ionicons } from "@expo/vector-icons";
import { addDays, addMonths, endOfMonth, format, isBefore, isSameDay, isSameMonth, nextMonday, startOfDay, startOfMonth, startOfWeek, subMonths } from "date-fns";
import { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "@/src/theme";

export type RescheduleRequest = {
  title: string;
  message: string;
  onPick: (date: string) => void;
};

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

/**
 * Bottom sheet for moving tasks to a new date: quick choices on top, a month
 * calendar for any other day. Past days can't be picked.
 */
export function RescheduleSheet({ request, onClose }: { request: RescheduleRequest | null; onClose: () => void }) {
  if (!request) return null;
  // Remount per request so the picked date and month reset each time it opens.
  return <SheetBody key={request.title + request.message} request={request} onClose={onClose} />;
}

function SheetBody({ request, onClose }: { request: RescheduleRequest; onClose: () => void }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const today = startOfDay(new Date());
  const [picked, setPicked] = useState<Date>(today);
  const [month, setMonth] = useState<Date>(startOfMonth(today));

  const quick = [
    { label: "Today", date: today },
    { label: "Tomorrow", date: addDays(today, 1) },
    { label: "Next Mon", date: nextMonday(today) },
    { label: "In a week", date: addDays(today, 7) },
  ];

  // Weeks start on Monday; always 6 rows so the sheet height doesn't jump between months.
  const gridStart = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const canGoBack = isBefore(startOfMonth(today), startOfMonth(month));

  const apply = () => {
    onClose();
    request.onPick(format(picked, "yyyy-MM-dd"));
  };

  return (
    <Modal visible transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} testID="reschedule-backdrop">
        <Pressable onPress={() => {}} style={[styles.sheet, { backgroundColor: colors.surface, paddingBottom: insets.bottom + 16 }]} testID="reschedule-sheet">
          <Text style={[styles.title, { color: colors.onSurface }]}>{request.title}</Text>
          <Text style={[styles.message, { color: colors.muted }]}>{request.message}</Text>

          <View style={styles.quickRow}>
            {quick.map((q) => {
              const on = isSameDay(q.date, picked);
              return (
                <Pressable
                  key={q.label}
                  testID={`reschedule-quick-${q.label}`}
                  onPress={() => {
                    setPicked(q.date);
                    setMonth(startOfMonth(q.date));
                  }}
                  style={[styles.quick, { backgroundColor: on ? colors.brandPrimary : colors.surfaceSecondary }]}
                >
                  <Text style={[styles.quickLabel, { color: on ? colors.onBrandPrimary : colors.onSurface }]}>{q.label}</Text>
                  <Text style={[styles.quickDate, { color: on ? colors.onBrandPrimary : colors.muted }]}>{format(q.date, "EEE d")}</Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.monthRow}>
            <Pressable onPress={() => canGoBack && setMonth(subMonths(month, 1))} disabled={!canGoBack} hitSlop={10} style={{ opacity: canGoBack ? 1 : 0.3 }} testID="reschedule-prev-month">
              <Ionicons name="chevron-back" size={20} color={colors.onSurface} />
            </Pressable>
            <Text style={[styles.monthLabel, { color: colors.onSurface }]}>{format(month, "MMMM yyyy")}</Text>
            <Pressable onPress={() => setMonth(addMonths(month, 1))} hitSlop={10} testID="reschedule-next-month">
              <Ionicons name="chevron-forward" size={20} color={colors.onSurface} />
            </Pressable>
          </View>

          <View style={styles.grid}>
            {WEEKDAYS.map((d, i) => (
              <Text key={`h${i}`} style={[styles.cell, styles.weekday, { color: colors.muted }]}>{d}</Text>
            ))}
            {days.map((d) => {
              const past = isBefore(d, today);
              const inMonth = isSameMonth(d, month) && d <= endOfMonth(month);
              const on = isSameDay(d, picked);
              const isToday = isSameDay(d, today);
              return (
                <Pressable
                  key={d.toISOString()}
                  disabled={past}
                  onPress={() => setPicked(d)}
                  style={styles.cell}
                  testID={`reschedule-day-${format(d, "yyyy-MM-dd")}`}
                  accessibilityLabel={format(d, "EEEE d MMMM")}
                  accessibilityState={{ selected: on, disabled: past }}
                >
                  <View style={[styles.dayCircle, on && { backgroundColor: colors.brandPrimary }, !on && isToday && { borderWidth: 1, borderColor: colors.brandPrimary }]}>
                    <Text
                      style={[
                        styles.dayText,
                        { color: on ? colors.onBrandPrimary : inMonth ? colors.onSurface : colors.muted },
                        past && { opacity: 0.3 },
                      ]}
                    >
                      {format(d, "d")}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.actions}>
            <Pressable onPress={onClose} style={[styles.button, { backgroundColor: colors.surfaceSecondary }]} testID="reschedule-cancel">
              <Text style={[styles.buttonText, { color: colors.onSurface }]}>Cancel</Text>
            </Pressable>
            <Pressable onPress={apply} style={[styles.button, { backgroundColor: colors.brandPrimary, flex: 2 }]} testID="reschedule-apply">
              <Text style={[styles.buttonText, { color: colors.onBrandPrimary }]}>Move to {format(picked, "EEE, d MMM")}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(20,22,30,0.45)" },
  sheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 18, paddingTop: 18 },
  title: { fontSize: 18, fontWeight: "700" },
  message: { fontSize: 13, marginTop: 4, marginBottom: 14 },
  quickRow: { flexDirection: "row", gap: 8 },
  quick: { flex: 1, borderRadius: 12, paddingVertical: 9, alignItems: "center" },
  quickLabel: { fontSize: 12, fontWeight: "700" },
  quickDate: { fontSize: 11, marginTop: 2 },
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 18, marginBottom: 6, paddingHorizontal: 4 },
  monthLabel: { fontSize: 15, fontWeight: "600" },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  cell: { width: `${100 / 7}%`, height: 40, alignItems: "center", justifyContent: "center" },
  weekday: { height: 24, fontSize: 11, fontWeight: "600", textAlign: "center", textAlignVertical: "center" },
  dayCircle: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  dayText: { fontSize: 14 },
  actions: { flexDirection: "row", gap: 10, marginTop: 14 },
  button: { flex: 1, minHeight: 48, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  buttonText: { fontSize: 15, fontWeight: "600" },
});
