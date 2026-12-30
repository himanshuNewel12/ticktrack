import { Ionicons } from "@expo/vector-icons";
import { addDays, format, startOfWeek } from "date-fns";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardHeight } from "@/src/utils/use-keyboard-height";

import { api } from "@/src/api";
import { useApp } from "@/src/app-context";
import { makeStyles, useTheme } from "@/src/theme";
import { storage } from "@/src/utils/storage";

/**
 * Fill today's timesheet — nothing else. Mirrors the web entry form's rules:
 * project → task (→ optional subtask) → activity → sub-activity, 15 min – 4 h per entry,
 * and the user must be clocked in. Other days, submit and approvals stay on the web.
 */

type Project = { id: string; name: string; status?: string };
type ApiTask = {
  id: string;
  title: string;
  status?: string;
  parentId?: string | null;
  parent?: { id: string; title: string } | null;
  taskTypeMasterId?: string | null;
  assigneeId?: string | null;
  taskAssignees?: { user: { id: string } }[];
};
type SubActivity = { id: string; name: string; isActive: boolean };
type Activity = { id: string; name: string; isActive: boolean; subActivities: SubActivity[] };
type TaskType = { id: string; name: string; isActive: boolean; activities: Activity[] };
type Entry = {
  id: string;
  date: string;
  hours: number;
  description?: string | null;
  project?: { name: string } | null;
  task?: { title: string; parent?: { title: string } | null } | null;
  taskSubActivity?: { name: string; activity?: { name: string } | null } | null;
};
type Timesheet = { id: string; status: string; entries?: Entry[] };

const DONE_TASK_STATUS = "COMPLETED";
const STEP_MINUTES = 15;
const MAX_MINUTES = 4 * 60;
const QUICK_DURATIONS = [30, 60, 120, 180, 240];
const EDITABLE_STATUSES = ["DRAFT", "REJECTED"];

function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/** Remembers the last project → task → activity so the next entry starts filled in. */
const LAST_PICK_KEY = "ticktrack.timesheet.lastPick.v1";
type LastPick = { projectId: string; taskId?: string | null; activityId?: string | null; subActivityId?: string | null };

/** Rounds to the 15-minute grid the server accepts (15 min – 4 h). */
const toEntryMinutes = (m: number) => Math.min(MAX_MINUTES, Math.max(STEP_MINUTES, Math.round(m / STEP_MINUTES) * STEP_MINUTES));

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h && m) return `${h}h ${m}m`;
  return h ? `${h}h` : `${m}m`;
}

export default function TimesheetScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { token, user, tasks: myTasks } = useApp();

  const today = useMemo(() => new Date(), []);
  const todayKey = format(today, "yyyy-MM-dd");
  const userId = user?.id;
  const canLogForOthersTasks = ["ADMIN", "PM", "TL"].includes(user?.role ?? "");

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [timesheet, setTimesheet] = useState<Timesheet | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [taskTypes, setTaskTypes] = useState<TaskType[]>([]);
  const [checkedIn, setCheckedIn] = useState<boolean | null>(null);

  const [projectId, setProjectId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<ApiTask[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [subtaskId, setSubtaskId] = useState<string | null>(null);
  const [activityId, setActivityId] = useState<string | null>(null);
  const [subActivityId, setSubActivityId] = useState<string | null>(null);
  const [minutes, setMinutes] = useState(60);
  const [description, setDescription] = useState("");
  const [workedMinutes, setWorkedMinutes] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [picker, setPicker] = useState<"project" | "task" | "subtask" | "activity" | "subActivity" | null>(null);

  // ── Load the week's timesheet (created if missing), projects, task types, check-in ──
  const loadAll = useCallback(async () => {
    if (!token || !userId) return;
    try {
      // Same week boundaries as the web: local Monday 00:00 → Sunday 00:00, sent as ISO.
      const monday = startOfWeek(new Date(), { weekStartsOn: 1 });
      const week = await api<Timesheet>(
        "/timesheets/weekly",
        {
          method: "POST",
          body: JSON.stringify({
            userId,
            startDate: monday.toISOString(),
            endDate: addDays(monday, 6).toISOString(),
          }),
        },
        token
      );
      const [full, projectList, tree, summary] = await Promise.all([
        api<Timesheet>(`/timesheets/${week.id}`, {}, token),
        api<Project[]>("/projects", {}, token).catch(() => [] as Project[]),
        api<TaskType[]>("/task-type-master", {}, token).catch(() => [] as TaskType[]),
        api<{ attendance?: { checkIn?: string | null; checkOut?: string | null } | null }>(
          `/attendance/summary?date=${todayKey}${deviceTimeZone() ? `&timeZone=${encodeURIComponent(deviceTimeZone()!)}` : ""}`,
          {},
          token
        ).catch(() => null),
      ]);
      setLoadError(null);
      setTimesheet(full ?? week);
      setProjects(
        (Array.isArray(projectList) ? projectList : []).slice().sort((a, b) => a.name.localeCompare(b.name))
      );
      setTaskTypes((Array.isArray(tree) ? tree : []).filter((t) => t.isActive));
      // null = unknown (no attendance permission) — the server still enforces it on save.
      setCheckedIn(summary ? Boolean(summary.attendance?.checkIn) : null);
      const inAt = summary?.attendance?.checkIn ? new Date(summary.attendance.checkIn).getTime() : NaN;
      const outAt = summary?.attendance?.checkOut ? new Date(summary.attendance.checkOut).getTime() : Date.now();
      setWorkedMinutes(Number.isFinite(inAt) ? Math.max(0, Math.round((outAt - inAt) / 60000)) : null);
    } catch (err: any) {
      setLoadError(err?.message || "Could not load your timesheet.");
    }
  }, [token, userId, todayKey]);

  useEffect(() => {
    let cancelled = false;
    // Deferred a tick so the load's state updates don't run inside the effect body.
    const timer = setTimeout(() => {
      void loadAll().finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [loadAll]);

  // ── Start from the last project/task/activity used ──
  const restore = useRef<LastPick | null>(null);
  const restoredProject = useRef(false);
  const projectIdRef = useRef(projectId);
  useEffect(() => {
    projectIdRef.current = projectId;
  }, [projectId]);
  useEffect(() => {
    if (restoredProject.current || loading || projects.length === 0) return;
    restoredProject.current = true;
    void storage.getItem(LAST_PICK_KEY, null).then((raw) => {
      if (typeof raw !== "string") return;
      try {
        const last = JSON.parse(raw) as LastPick;
        // Skip if the user already picked a project while this was loading.
        if (projectIdRef.current || !last?.projectId || !projects.some((p) => p.id === last.projectId)) return;
        restore.current = last;
        setTasks([]);
        setTasksLoading(true);
        setProjectId(last.projectId);
      } catch {}
    });
  }, [loading, projects]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadAll();
    setRefreshing(false);
  };

  // ── Tasks for the chosen project (only mine unless ADMIN/PM/TL, like the web) ──
  useEffect(() => {
    if (!projectId || !token || !user?.id) return;
    let cancelled = false;
    const query = `projectId=${encodeURIComponent(projectId)}${canLogForOthersTasks ? "" : `&assigneeId=${encodeURIComponent(user.id)}`}`;
    api<ApiTask[]>(`/tasks?${query}`, {}, token)
      .then((list) => {
        if (cancelled) return;
        const all = Array.isArray(list) ? list : [];
        setTasks(
          canLogForOthersTasks
            ? all
            : all.filter((t) => t.assigneeId === user.id || (t.taskAssignees ?? []).some((a) => a.user?.id === user.id))
        );
      })
      .catch(() => {
        if (!cancelled) setTasks([]);
      })
      .finally(() => {
        if (!cancelled) setTasksLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, token, user?.id, canLogForOthersTasks]);

  // Top-level tasks, plus subtasks whose parent isn't visible (else they'd be unreachable).
  const { taskOptions, subtasksByTask } = useMemo(() => {
    const open = tasks.filter((t) => t.status !== DONE_TASK_STATUS);
    const top = open.filter((t) => !t.parentId);
    const topIds = new Set(top.map((t) => t.id));
    const orphans = open.filter((t) => t.parentId && !topIds.has(t.parentId));
    const byTask = new Map<string, ApiTask[]>();
    open.forEach((t) => {
      if (t.parentId && topIds.has(t.parentId)) byTask.set(t.parentId, [...(byTask.get(t.parentId) ?? []), t]);
    });
    return {
      taskOptions: [
        ...top.map((t) => ({ id: t.id, label: t.title })),
        ...orphans.map((t) => ({ id: t.id, label: t.parent ? `${t.title} (subtask of ${t.parent.title})` : t.title })),
      ],
      subtasksByTask: byTask,
    };
  }, [tasks]);

  // Once the remembered project's tasks arrive, reselect the remembered task and activity.
  useEffect(() => {
    const last = restore.current;
    if (!last || tasksLoading || projectId !== last.projectId) return;
    restore.current = null;
    if (!last.taskId || !tasks.some((t) => t.id === last.taskId && t.status !== DONE_TASK_STATUS)) return;
    setTaskId(last.taskId);
    const type = taskTypes.find((tt) => tt.id === tasks.find((t) => t.id === last.taskId)?.taskTypeMasterId);
    const act = type?.activities.find((a) => a.id === last.activityId && a.isActive);
    if (!act) return;
    setActivityId(act.id);
    if (act.subActivities.some((x) => x.id === last.subActivityId && x.isActive)) setSubActivityId(last.subActivityId ?? null);
  }, [tasks, tasksLoading, projectId, taskTypes]);

  const selectedTask = tasks.find((t) => t.id === taskId) ?? null;
  const subtaskOptions = (taskId ? subtasksByTask.get(taskId) ?? [] : []).map((t) => ({ id: t.id, label: t.title }));
  // Task type always comes from the chosen top-level task, never the subtask.
  const taskType = taskTypes.find((t) => t.id === selectedTask?.taskTypeMasterId) ?? null;
  const activities = (taskType?.activities ?? []).filter((a) => a.isActive);
  const activity = activities.find((a) => a.id === activityId) ?? null;
  const subActivities = (activity?.subActivities ?? []).filter((s) => s.isActive);

  const todaysEntries = useMemo(
    () => (timesheet?.entries ?? []).filter((e) => String(e.date).slice(0, 10) === todayKey),
    [timesheet, todayKey]
  );
  const loggedMinutes = Math.round(todaysEntries.reduce((sum, e) => sum + (Number(e.hours) || 0), 0) * 60);
  const locked = timesheet ? !EDITABLE_STATUSES.includes(timesheet.status) : false;

  const selectProject = (id: string) => {
    if (id !== projectId) {
      setTasks([]);
      setTasksLoading(true);
      setTaskId(null);
      setSubtaskId(null);
      setActivityId(null);
      setSubActivityId(null);
    }
    setProjectId(id);
  };
  const selectTask = (id: string) => {
    setTaskId(id);
    setSubtaskId(null);
    setActivityId(null);
    setSubActivityId(null);
  };
  const selectActivity = (id: string) => {
    setActivityId(id);
    setSubActivityId(null);
  };

  const missing = !projectId
    ? "Choose a project"
    : !taskId
    ? "Choose a task"
    : !subActivityId
    ? "Choose an activity and sub-activity"
    : null;

  const addEntry = async () => {
    if (!timesheet || !token || missing || saving) return;
    if (checkedIn === false) {
      Alert.alert("Clock in first", "Please clock in before filling the timesheet.");
      return;
    }
    setSaving(true);
    try {
      const created = await api<{ effortWarning?: string | null }>(
        `/timesheets/${timesheet.id}/entry`,
        {
          method: "POST",
          body: JSON.stringify({
            projectId,
            taskId: subtaskId || taskId,
            taskSubActivityMasterId: subActivityId,
            // Same encoding as the web form: the calendar day at 00:00 UTC.
            date: `${todayKey}T00:00:00.000Z`,
            hours: minutes / 60,
            description: description.trim() || undefined,
            timeZone: deviceTimeZone(),
          }),
        },
        token
      );
      if (projectId) {
        const pick: LastPick = { projectId, taskId, activityId, subActivityId };
        void storage.setItem(LAST_PICK_KEY, JSON.stringify(pick));
      }
      // Keep project/task/activity so another entry on the same work is quick; reset the rest.
      setDescription("");
      setMinutes(60);
      await loadAll();
      if (created?.effortWarning) Alert.alert("Saved — over estimate", created.effortWarning);
    } catch (err: any) {
      Alert.alert("Could not add entry", err?.message || "Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const deleteEntry = (entry: Entry) => {
    Alert.alert("Delete entry", `Remove ${formatDuration(Number(entry.hours) * 60)} logged on "${entry.task?.title ?? entry.project?.name ?? "this entry"}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          try {
            await api(`/timesheets/entry/${entry.id}`, { method: "DELETE" }, token ?? undefined);
            await loadAll();
          } catch (err: any) {
            Alert.alert("Could not delete", err?.message || "Please try again.");
          }
        },
      },
    ]);
  };

  // ── Picker sheet content ──
  const pickerConfig = (() => {
    switch (picker) {
      case "project":
        return { title: "Project", options: projects.map((p) => ({ id: p.id, label: p.name })), selected: projectId, onSelect: selectProject, empty: "No projects available to you." };
      case "task":
        return { title: "Task", options: taskOptions, selected: taskId, onSelect: selectTask, empty: tasksLoading ? "Loading tasks…" : "No open tasks assigned to you in this project." };
      case "subtask":
        return { title: "Subtask (optional)", options: [{ id: "", label: "None — log on the task" }, ...subtaskOptions], selected: subtaskId ?? "", onSelect: (id: string) => setSubtaskId(id || null), empty: "" };
      case "activity":
        return { title: "Activity", options: activities.map((a) => ({ id: a.id, label: a.name })), selected: activityId, onSelect: selectActivity, empty: "No activities set up for this task's type." };
      case "subActivity":
        return { title: "Sub-activity", options: subActivities.map((s) => ({ id: s.id, label: s.name })), selected: subActivityId, onSelect: setSubActivityId, empty: "No sub-activities for this activity." };
      default:
        return null;
    }
  })();

  const projectName = projects.find((p) => p.id === projectId)?.name;
  // ── Suggestions: tasks finished today that aren't in the timesheet yet ──
  const suggestions = useMemo(() => {
    const out: { key: string; title: string; minutes: number }[] = [];
    const loggedText = todaysEntries.map((e) => (e.description ?? "").toLowerCase()).join("\n");
    for (const t of myTasks) {
      if (!t.completed || !t.completedAt || String(t.completedAt).slice(0, 10) !== todayKey) continue;
      if (loggedText.includes(t.title.toLowerCase())) continue;
      out.push({ key: `d:${t.id}`, title: t.title, minutes: 30 });
    }
    return out.slice(0, 8);
  }, [myTasks, todayKey, todaysEntries]);
  const unloggedWork = workedMinutes !== null ? Math.max(0, workedMinutes - loggedMinutes) : null;

  const taskLabel = taskOptions.find((t) => t.id === taskId)?.label;
  const subtaskLabel = subtaskOptions.find((t) => t.id === subtaskId)?.label;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable testID="timesheet-back" onPress={() => router.back()} hitSlop={10} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={24} color={colors.onSurface} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Timesheet</Text>
          <Text style={styles.headerSub}>{format(today, "EEEE, d MMM yyyy")}</Text>
        </View>
        <View style={styles.totalPill}>
          <Ionicons name="time-outline" size={15} color={colors.brandPrimary} />
          <Text style={styles.totalText}>{formatDuration(loggedMinutes)}</Text>
        </View>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.brandPrimary} />
        </View>
      ) : loadError ? (
        <View style={styles.center}>
          <Ionicons name="cloud-offline-outline" size={36} color={colors.muted} />
          <Text style={styles.errorText}>{loadError}</Text>
          <Pressable onPress={() => { setLoading(true); void loadAll().finally(() => setLoading(false)); }} style={styles.retryBtn}>
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <ScrollView
            contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
            keyboardShouldPersistTaps="handled"
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brandPrimary} colors={[colors.brandPrimary]} />}
          >
            {locked ? (
              <Banner icon="lock-closed-outline" color={colors.muted} text={`This week's timesheet is ${timesheet?.status.toLowerCase()}, so entries can't be added or removed.`} styles={styles} />
            ) : checkedIn === false ? (
              <Banner icon="alert-circle-outline" color={colors.warning} text="Please clock in before filling the timesheet." styles={styles} />
            ) : null}

            {workedMinutes !== null && workedMinutes > 0 ? (
              <View style={styles.workedRow} testID="ts-worked">
                <Text style={styles.workedText}>
                  Clocked in {formatDuration(workedMinutes)} · logged {formatDuration(loggedMinutes)}
                </Text>
                {unloggedWork && unloggedWork >= STEP_MINUTES ? (
                  <Text style={[styles.workedText, { color: colors.warning, fontWeight: "600" }]}>{formatDuration(unloggedWork)} not logged</Text>
                ) : null}
              </View>
            ) : null}

            {!locked && suggestions.length > 0 ? (
              <View style={styles.suggestCard} testID="ts-suggestions">
                <Text style={styles.cardTitle}>Suggested from today</Text>
                <Text style={styles.hint}>Tap one to fill in the time and description, then pick the project and activity.</Text>
                {suggestions.map((sg) => {
                  const on = description === sg.title && minutes === toEntryMinutes(sg.minutes);
                  return (
                    <Pressable
                      key={sg.key}
                      testID={`ts-suggest-${sg.key}`}
                      onPress={() => {
                        setDescription(sg.title);
                        setMinutes(toEntryMinutes(sg.minutes));
                      }}
                      style={[styles.suggestRow, on && styles.suggestRowOn]}
                    >
                      <Ionicons name="checkmark-done-outline" size={17} color={colors.brandPrimary} />
                      <Text style={styles.suggestTitle} numberOfLines={1}>{sg.title}</Text>
                      <Text style={styles.suggestMeta}>done</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {!locked ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Add entry for today</Text>

                <Field label="Project" value={projectName} placeholder="Select project" onPress={() => setPicker("project")} styles={styles} colors={colors} testID="ts-project" />
                <Field
                  label="Task"
                  value={taskLabel}
                  placeholder={projectId ? (tasksLoading ? "Loading tasks…" : "Select task") : "Choose a project first"}
                  disabled={!projectId}
                  onPress={() => setPicker("task")}
                  styles={styles}
                  colors={colors}
                  testID="ts-task"
                />
                {subtaskOptions.length > 0 ? (
                  <Field label="Subtask (optional)" value={subtaskLabel} placeholder="None" onPress={() => setPicker("subtask")} styles={styles} colors={colors} testID="ts-subtask" />
                ) : null}
                <Field
                  label="Activity"
                  value={activity?.name}
                  placeholder={!taskId ? "Choose a task first" : activities.length ? "Select activity" : "No activities for this task type"}
                  disabled={!taskId || activities.length === 0}
                  onPress={() => setPicker("activity")}
                  styles={styles}
                  colors={colors}
                  testID="ts-activity"
                />
                <Field
                  label="Sub-activity"
                  value={subActivities.find((s) => s.id === subActivityId)?.name}
                  placeholder={activity ? "Select sub-activity" : "Choose an activity first"}
                  disabled={!activity}
                  onPress={() => setPicker("subActivity")}
                  styles={styles}
                  colors={colors}
                  testID="ts-subactivity"
                />

                {/* Duration */}
                <Text style={styles.fieldLabel}>Duration</Text>
                <View style={styles.durationRow}>
                  <Pressable testID="ts-minus" onPress={() => setMinutes((m) => Math.max(STEP_MINUTES, m - STEP_MINUTES))} style={styles.stepBtn} hitSlop={6}>
                    <Ionicons name="remove" size={20} color={colors.onSurface} />
                  </Pressable>
                  <Text style={styles.durationValue}>{formatDuration(minutes)}</Text>
                  <Pressable testID="ts-plus" onPress={() => setMinutes((m) => Math.min(MAX_MINUTES, m + STEP_MINUTES))} style={styles.stepBtn} hitSlop={6}>
                    <Ionicons name="add" size={20} color={colors.onSurface} />
                  </Pressable>
                </View>
                <View style={styles.quickRow}>
                  {QUICK_DURATIONS.map((q) => (
                    <Pressable key={q} onPress={() => setMinutes(q)} style={[styles.quickChip, minutes === q && styles.quickChipActive]}>
                      <Text style={[styles.quickText, minutes === q && styles.quickTextActive]}>{formatDuration(q)}</Text>
                    </Pressable>
                  ))}
                </View>
                <Text style={styles.hint}>Max 4h per entry — add another entry for more.</Text>

                {/* Description */}
                <Text style={styles.fieldLabel}>Description (optional)</Text>
                <TextInput
                  testID="ts-description"
                  value={description}
                  onChangeText={setDescription}
                  placeholder="What did you work on?"
                  placeholderTextColor={colors.muted}
                  multiline
                  style={styles.input}
                />

                <Pressable
                  testID="ts-add"
                  onPress={addEntry}
                  disabled={Boolean(missing) || saving}
                  style={({ pressed }) => [styles.addBtn, (missing || saving) && styles.addBtnDisabled, pressed && { opacity: 0.85 }]}
                >
                  {saving ? (
                    <ActivityIndicator color={colors.onBrandPrimary} />
                  ) : (
                    <Text style={styles.addText}>{missing ?? `Add ${formatDuration(minutes)}`}</Text>
                  )}
                </Pressable>
              </View>
            ) : null}

            {/* Today's entries */}
            <Text style={styles.sectionTitle}>Logged today</Text>
            {todaysEntries.length === 0 ? (
              <Text style={styles.emptyText}>Nothing logged yet today.</Text>
            ) : (
              <View style={styles.card}>
                {todaysEntries.map((e, i) => (
                  <View key={e.id} style={[styles.entryRow, i < todaysEntries.length - 1 && styles.entryBorder]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.entryTitle} numberOfLines={1}>
                        {e.task?.title ?? "—"}
                      </Text>
                      <Text style={styles.entryMeta} numberOfLines={1}>
                        {[e.project?.name, e.taskSubActivity?.activity?.name, e.taskSubActivity?.name].filter(Boolean).join(" · ")}
                      </Text>
                      {e.description ? (
                        <Text style={styles.entryDesc} numberOfLines={2}>{e.description}</Text>
                      ) : null}
                    </View>
                    <Text style={styles.entryHours}>{formatDuration(Number(e.hours) * 60)}</Text>
                    {!locked ? (
                      <Pressable testID={`ts-delete-${e.id}`} onPress={() => deleteEntry(e)} hitSlop={8} style={{ marginLeft: 8 }}>
                        <Ionicons name="trash-outline" size={18} color={colors.error} />
                      </Pressable>
                    ) : null}
                  </View>
                ))}
              </View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      )}

      <PickerSheet
        visible={Boolean(pickerConfig)}
        title={pickerConfig?.title ?? ""}
        options={pickerConfig?.options ?? []}
        selected={pickerConfig?.selected ?? null}
        empty={pickerConfig?.empty ?? ""}
        onSelect={(id) => {
          pickerConfig?.onSelect(id);
          setPicker(null);
        }}
        onClose={() => setPicker(null)}
      />
    </View>
  );
}

function Banner({ icon, color, text, styles }: { icon: keyof typeof Ionicons.glyphMap; color: string; text: string; styles: ReturnType<typeof useStyles> }) {
  return (
    <View style={[styles.banner, { borderColor: color }]}>
      <Ionicons name={icon} size={18} color={color} />
      <Text style={styles.bannerText}>{text}</Text>
    </View>
  );
}

function Field({
  label,
  value,
  placeholder,
  disabled,
  onPress,
  styles,
  colors,
  testID,
}: {
  label: string;
  value?: string;
  placeholder: string;
  disabled?: boolean;
  onPress: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
  testID: string;
}) {
  return (
    <>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Pressable testID={testID} onPress={onPress} disabled={disabled} style={[styles.field, disabled && { opacity: 0.5 }]}>
        <Text style={[styles.fieldValue, !value && { color: colors.muted }]} numberOfLines={1}>
          {value ?? placeholder}
        </Text>
        <Ionicons name="chevron-down" size={16} color={colors.muted} />
      </Pressable>
    </>
  );
}

function PickerSheet({
  visible,
  title,
  options,
  selected,
  empty,
  onSelect,
  onClose,
}: {
  visible: boolean;
  title: string;
  options: { id: string; label: string }[];
  selected: string | null;
  empty: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;

  const close = () => {
    setQuery("");
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <View style={[styles.sheetOverlay, { paddingBottom: keyboardHeight }]}>
        <Pressable style={StyleSheetAbsolute} onPress={close} />
        <View style={[styles.sheet, { paddingBottom: keyboardHeight ? 12 : insets.bottom + 12 }]}>
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{title}</Text>
            <Pressable onPress={close} hitSlop={10}>
              <Ionicons name="close" size={22} color={colors.onSurface} />
            </Pressable>
          </View>
          {options.length > 8 ? (
            <View style={styles.sheetSearch}>
              <Ionicons name="search" size={16} color={colors.muted} />
              <TextInput value={query} onChangeText={setQuery} placeholder="Search" placeholderTextColor={colors.muted} style={styles.sheetSearchInput} autoCorrect={false} />
            </View>
          ) : null}
          <FlatList
            data={shown}
            keyExtractor={(o) => o.id || "none"}
            keyboardShouldPersistTaps="handled"
            // Keep the list short enough to stay above the keyboard.
            style={{ maxHeight: keyboardHeight ? 240 : 420 }}
            ListEmptyComponent={<Text style={styles.emptyText}>{q ? "No matches." : empty}</Text>}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => {
                  setQuery("");
                  onSelect(item.id);
                }}
                style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.surfaceSecondary }]}
              >
                <Text style={styles.optionText} numberOfLines={2}>{item.label}</Text>
                {selected === item.id ? <Ionicons name="checkmark-circle" size={20} color={colors.brandPrimary} /> : null}
              </Pressable>
            )}
          />
        </View>
      </View>
    </Modal>
  );
}

const StyleSheetAbsolute = { position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0 };

const useStyles = makeStyles((colors) => ({
  workedRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 6, marginBottom: 12, paddingHorizontal: 2 },
  workedText: { color: colors.onSurfaceSecondary, fontSize: 13 },
  suggestCard: { backgroundColor: colors.surfaceSecondary, borderRadius: 16, padding: 14, marginBottom: 16 },
  suggestRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 10, borderRadius: 12, marginTop: 8, backgroundColor: colors.surface },
  suggestRowOn: { backgroundColor: colors.brandTertiary },
  suggestTitle: { flex: 1, color: colors.onSurface, fontSize: 14 },
  suggestMeta: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  screen: { flex: 1, backgroundColor: colors.surface },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  backBtn: { padding: 4 },
  headerTitle: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  headerSub: { color: colors.muted, fontSize: 13, marginTop: 1 },
  totalPill: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: colors.brandTertiary, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 },
  totalText: { color: colors.brandPrimary, fontSize: 13, fontWeight: "700" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  errorText: { color: colors.onSurfaceSecondary, fontSize: 14, textAlign: "center" },
  retryBtn: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 12, backgroundColor: colors.brandPrimary },
  retryText: { color: colors.onBrandPrimary, fontWeight: "600" },
  content: { paddingHorizontal: 16, paddingTop: 4 },
  banner: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 12, backgroundColor: colors.surfaceSecondary },
  bannerText: { flex: 1, color: colors.onSurfaceSecondary, fontSize: 13 },
  card: { backgroundColor: colors.surfaceSecondary, borderRadius: 16, padding: 14, marginBottom: 16 },
  cardTitle: { color: colors.onSurface, fontSize: 16, fontWeight: "700", marginBottom: 4 },
  fieldLabel: { color: colors.muted, fontSize: 12, fontWeight: "600", marginTop: 12, marginBottom: 6 },
  field: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, backgroundColor: colors.surface, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12, borderWidth: 1, borderColor: colors.border },
  fieldValue: { flex: 1, color: colors.onSurface, fontSize: 15 },
  durationRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: colors.surface, borderRadius: 12, padding: 6, borderWidth: 1, borderColor: colors.border },
  stepBtn: { width: 40, height: 40, borderRadius: 10, backgroundColor: colors.surfaceSecondary, alignItems: "center", justifyContent: "center" },
  durationValue: { color: colors.onSurface, fontSize: 20, fontWeight: "700" },
  quickRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
  quickChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  quickChipActive: { backgroundColor: colors.brandTertiary, borderColor: colors.brandPrimary },
  quickText: { color: colors.onSurfaceSecondary, fontSize: 13, fontWeight: "500" },
  quickTextActive: { color: colors.brandPrimary, fontWeight: "700" },
  hint: { color: colors.muted, fontSize: 12, marginTop: 8 },
  input: { backgroundColor: colors.surface, borderRadius: 12, padding: 12, minHeight: 70, textAlignVertical: "top", color: colors.onSurface, fontSize: 15, borderWidth: 1, borderColor: colors.border },
  addBtn: { marginTop: 16, minHeight: 50, borderRadius: 14, backgroundColor: colors.brandPrimary, alignItems: "center", justifyContent: "center" },
  addBtnDisabled: { opacity: 0.5 },
  addText: { color: colors.onBrandPrimary, fontSize: 15, fontWeight: "700" },
  sectionTitle: { color: colors.onSurface, fontSize: 16, fontWeight: "700", marginBottom: 8 },
  emptyText: { color: colors.muted, fontSize: 14, textAlign: "center", paddingVertical: 18 },
  entryRow: { flexDirection: "row", alignItems: "center", paddingVertical: 10 },
  entryBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
  entryTitle: { color: colors.onSurface, fontSize: 15, fontWeight: "600" },
  entryMeta: { color: colors.muted, fontSize: 12, marginTop: 2 },
  entryDesc: { color: colors.onSurfaceSecondary, fontSize: 12, marginTop: 4 },
  entryHours: { color: colors.brandPrimary, fontSize: 14, fontWeight: "700", marginLeft: 8 },
  sheetOverlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.45)" },
  sheet: { backgroundColor: colors.surface, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 14 },
  sheetHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 },
  sheetTitle: { color: colors.onSurface, fontSize: 17, fontWeight: "700" },
  sheetSearch: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.surfaceSecondary, borderRadius: 12, paddingHorizontal: 12, marginBottom: 8 },
  sheetSearchInput: { flex: 1, color: colors.onSurface, fontSize: 15, paddingVertical: 10 },
  option: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingVertical: 14, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: colors.border },
  optionText: { flex: 1, color: colors.onSurface, fontSize: 15 },
}));
