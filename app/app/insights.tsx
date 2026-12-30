import { Ionicons } from "@expo/vector-icons";
import { endOfDay, format, isSameDay, startOfDay, subDays } from "date-fns";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useApp } from "@/src/app-context";
import { getTaskAssigneeIds } from "@/src/features/tasks/shared";
import { isTaskOverdue } from "@/src/features/tasks/task-filters";
import { makeStyles, useTheme } from "@/src/theme";
import type { Task } from "@/src/types";
import { parseTaskDate } from "@/src/utils/date-utils";

const CHART_HEIGHT = 120;
const MANAGER_ROLES = ["ADMIN", "PM", "TL"];


/**
 * Your last 7 days at a glance: what you finished, how much was on time,
 * and the tasks you keep pushing back. Managers also see open/overdue work per person.
 * Computed from the tasks already loaded in the app, so nothing extra is fetched.
 */
export default function InsightsScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { tasks, user } = useApp();
  const userId = user?.id ?? "";
  const isManager = Boolean(user?.isReportingAuthority || MANAGER_ROLES.includes(user?.role ?? ""));

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => startOfDay(subDays(new Date(), 6 - i))), []);
  const [picked, setPicked] = useState(6); // today

  const mine = useMemo(() => {
    const isMine = (t: Task) => {
      const ids = getTaskAssigneeIds(t);
      return ids.length ? ids.includes(userId) : t.createdById === userId || t.createdBy?.id === userId;
    };
    return tasks.filter(isMine);
  }, [tasks, userId]);

  const stats = useMemo(() => {
    const from = days[0];
    const perDay = days.map(() => 0);
    let completed = 0;
    let withDue = 0;
    let onTime = 0;
    for (const t of mine) {
      if (!t.completed || !t.completedAt) continue;
      const done = new Date(t.completedAt);
      if (isNaN(done.getTime()) || done < from) continue;
      completed++;
      const idx = days.findIndex((d) => isSameDay(d, done));
      if (idx >= 0) perDay[idx]++;
      const due = t.due_date ? parseTaskDate(t.due_date) : null;
      if (due) {
        withDue++;
        if (done <= endOfDay(due)) onTime++;
      }
    }
    const open = mine.filter((t) => !t.completed);
    return {
      perDay,
      completed,
      onTimeRate: withDue ? Math.round((onTime / withDue) * 100) : null,
      openCount: open.length,
      overdueCount: open.filter(isTaskOverdue).length,
      postponed: open.filter((t) => (t.postponeCount ?? 0) > 0).sort((a, b) => (b.postponeCount ?? 0) - (a.postponeCount ?? 0)).slice(0, 5),
    };
  }, [mine, days]);

  const team = useMemo(() => {
    if (!isManager) return [];
    const byPerson = new Map<string, { id: string; name: string; open: number; overdue: number }>();
    for (const t of tasks) {
      if (t.completed) continue;
      const people = t.assignees?.length
        ? t.assignees.map((a) => ({ id: a.id, name: a.name }))
        : t.assignee
          ? [{ id: t.assignee.id, name: [t.assignee.firstName, t.assignee.lastName].filter(Boolean).join(" ") || t.assignee.email || "Unknown" }]
          : [];
      for (const p of people) {
        if (!p.id || p.id === userId) continue;
        const cur = byPerson.get(p.id) ?? { id: p.id, name: p.name || "Unknown", open: 0, overdue: 0 };
        cur.open++;
        if (isTaskOverdue(t)) cur.overdue++;
        byPerson.set(p.id, cur);
      }
    }
    return [...byPerson.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open).slice(0, 10);
  }, [tasks, isManager, userId]);

  const max = Math.max(1, ...stats.perDay);
  const pickedCount = stats.perDay[picked];

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.back} testID="insights-back">
          <Ionicons name="chevron-back" size={24} color={colors.onSurface} />
        </Pressable>
        <View>
          <Text style={styles.headerTitle}>Your week</Text>
          <Text style={styles.headerSub}>Last 7 days</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]} showsVerticalScrollIndicator={false}>
        <View style={styles.tiles}>
          <Tile label="Completed" value={String(stats.completed)} styles={styles} />
          <Tile label="On time" value={stats.onTimeRate === null ? "—" : `${stats.onTimeRate}%`} styles={styles} />
        </View>
        <View style={styles.tiles}>
          <Tile label="Open" value={String(stats.openCount)} styles={styles} />
          <Tile label="Overdue" value={String(stats.overdueCount)} icon={stats.overdueCount ? "alert-circle" : undefined} iconColor={colors.error} styles={styles} />
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Completed per day</Text>
          <Text style={styles.cardValue} testID="insights-picked">
            {pickedCount} {pickedCount === 1 ? "task" : "tasks"} · {picked === 6 ? "Today" : format(days[picked], "EEEE, d MMM")}
          </Text>
          <View style={styles.chart} accessibilityLabel={`Tasks completed per day: ${days.map((d, i) => `${format(d, "EEE")} ${stats.perDay[i]}`).join(", ")}`}>
            {days.map((d, i) => {
              const h = stats.perDay[i] ? Math.max(4, (stats.perDay[i] / max) * CHART_HEIGHT) : 0;
              return (
                <Pressable key={i} onPress={() => setPicked(i)} style={styles.barSlot} testID={`insights-bar-${i}`} hitSlop={4}>
                  <View style={styles.barTrack}>
                    <View style={[styles.bar, { height: h, backgroundColor: colors.brandPrimary, opacity: i === picked ? 1 : 0.55 }]} />
                  </View>
                  <Text style={[styles.barLabel, i === picked && styles.barLabelOn]}>{format(d, "EEEEE")}</Text>
                </Pressable>
              );
            })}
            <View style={styles.baseline} pointerEvents="none" />
          </View>
        </View>

        {stats.postponed.length ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Keeps getting pushed back</Text>
            <Text style={styles.cardHint}>Worth breaking down, handing off, or dropping.</Text>
            {stats.postponed.map((t) => (
              <View key={t.id} style={styles.listRow}>
                <Text style={styles.listTitle} numberOfLines={1}>{t.title}</Text>
                <Text style={styles.listMeta}>postponed {t.postponeCount}×</Text>
              </View>
            ))}
          </View>
        ) : null}

        {isManager && team.length ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Team</Text>
            <Text style={styles.cardHint}>Open work per person, from the tasks visible to you.</Text>
            <View style={styles.listRow}>
              <Text style={[styles.listTitle, styles.colHead]}>Person</Text>
              <Text style={[styles.num, styles.colHead]}>Open</Text>
              <Text style={[styles.num, styles.colHead]}>Overdue</Text>
            </View>
            {team.map((p) => (
              <View key={p.id} style={styles.listRow}>
                <Text style={styles.listTitle} numberOfLines={1}>{p.name}</Text>
                <Text style={styles.num}>{p.open}</Text>
                <View style={[styles.num, { flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 4 }]}>
                  {p.overdue ? <Ionicons name="alert-circle" size={13} color={colors.error} /> : null}
                  <Text style={styles.numText}>{p.overdue}</Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        <Text style={styles.footnote}>Based on the tasks loaded in the app.</Text>
      </ScrollView>
    </View>
  );
}

function Tile({ label, value, icon, iconColor, styles }: { label: string; value: string; icon?: "alert-circle"; iconColor?: string; styles: ReturnType<typeof useStyles> }) {
  return (
    <View style={styles.tile}>
      <Text style={styles.tileLabel}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {icon ? <Ionicons name={icon} size={16} color={iconColor} /> : null}
        <Text style={styles.tileValue}>{value}</Text>
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  screen: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  back: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  headerTitle: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  headerSub: { color: colors.muted, fontSize: 12, marginTop: 2 },
  content: { paddingHorizontal: 16, paddingTop: 4 },
  tiles: { flexDirection: "row", gap: 10, marginBottom: 10 },
  tile: { flex: 1, backgroundColor: colors.surfaceSecondary, borderRadius: 16, padding: 14 },
  tileLabel: { color: colors.muted, fontSize: 12, fontWeight: "500" },
  tileValue: { color: colors.onSurface, fontSize: 24, fontWeight: "600", marginTop: 4 },
  card: { backgroundColor: colors.surfaceSecondary, borderRadius: 16, padding: 14, marginTop: 6, marginBottom: 10 },
  cardTitle: { color: colors.onSurface, fontSize: 15, fontWeight: "700" },
  cardHint: { color: colors.muted, fontSize: 12, marginTop: 2, marginBottom: 6 },
  cardValue: { color: colors.onSurfaceSecondary, fontSize: 13, marginTop: 4, marginBottom: 12 },
  chart: { flexDirection: "row", alignItems: "flex-end", height: CHART_HEIGHT + 22 },
  barSlot: { flex: 1, alignItems: "center", paddingHorizontal: 1 /* 2px gap between bars */ },
  barTrack: { height: CHART_HEIGHT, width: "70%", maxWidth: 28, justifyContent: "flex-end" },
  bar: { width: "100%", borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  barLabel: { color: colors.muted, fontSize: 11, marginTop: 6 },
  barLabelOn: { color: colors.onSurface, fontWeight: "700" },
  baseline: { position: "absolute", left: 0, right: 0, top: CHART_HEIGHT, height: 1, backgroundColor: colors.divider },
  listRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 40, borderBottomWidth: 1, borderBottomColor: colors.divider },
  listTitle: { flex: 1, color: colors.onSurface, fontSize: 14 },
  listMeta: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  colHead: { color: colors.muted, fontSize: 11, fontWeight: "700" },
  num: { width: 64, textAlign: "right", color: colors.onSurface, fontSize: 14 },
  numText: { color: colors.onSurface, fontSize: 14 },
  footnote: { color: colors.muted, fontSize: 12, textAlign: "center", marginTop: 12, lineHeight: 17 },
}));
