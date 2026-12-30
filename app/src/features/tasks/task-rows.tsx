import { addDays, formatDistanceToNow, isSameDay, parseISO, format } from "date-fns";
import { useEffect, useMemo, useRef } from "react";
import { ActivityIndicator, Animated, PanResponder, Pressable, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { useTheme } from "@/src/theme";
import type { Reminder, Task, TaskList } from "@/src/types";
import { playPopSound } from "@/src/utils/sound";
import { peopleInitials } from "@/src/utils/initials";
import { parseTaskDate, formatTaskDueDateDisplay } from "@/src/utils/date-utils";
import { Ionicons, REMINDER_LABELS } from "./shared";
import { useStyles } from "./styles";
import { isTaskOverdue } from "./task-filters";

export function EmptyState({ title, copy, icon, styles, colors }: { title: string; copy: string; icon: string | null; styles: ReturnType<typeof useStyles>; colors: ReturnType<typeof useTheme>["colors"] }) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIllustration}>
        <View style={styles.emptyBlob} />
        <View style={styles.emptyTray}>
          {icon ? <Text style={{ fontSize: 40 }}>{icon}</Text> : <Ionicons name="file-tray-outline" size={44} color={colors.brandPrimary} />}
        </View>
        <View style={styles.starOne} />
        <View style={styles.starTwo} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyCopy}>{copy}</Text>
    </View>
  );
}

export function ReminderCard({ reminder, onDismiss, styles, colors }: { reminder: Reminder; onDismiss: () => void; styles: ReturnType<typeof useStyles>; colors: ReturnType<typeof useTheme>["colors"] }) {
  let relative = "";
  try { relative = formatDistanceToNow(parseISO(reminder.trigger_at), { addSuffix: true }); } catch { relative = ""; }
  return (
    <View style={styles.reminderCard} testID={`reminder-card-${reminder.task_id}`}>
      <View style={styles.reminderPulse}><Ionicons name="notifications" size={15} color={colors.onWarning} /></View>
      <View style={{ flex: 1 }}>
        <Text style={styles.reminderTitle} numberOfLines={1}>{reminder.title}</Text>
        <Text style={styles.reminderMeta}>{REMINDER_LABELS[reminder.reminder_key] ?? "Reminder"} · {relative || "now"}</Text>
      </View>
      <Pressable testID={`dismiss-${reminder.task_id}-${reminder.reminder_key}`} onPress={onDismiss} style={styles.reminderDismiss}>
        <Text style={styles.reminderDismissText}>Got it</Text>
      </Pressable>
    </View>
  );
}

// A task I may escalate: view-only (no complete/delete), with an Escalate action.
export function EscalationRow({
  task,
  busy,
  onPress,
  onEscalate,
  isLast,
  styles,
  colors,
}: {
  task: Task;
  busy: boolean;
  onPress: (task: Task) => void;
  onEscalate: (task: Task) => void;
  isLast?: boolean;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const due = formatTaskDueDateDisplay(task.due_date);
  return (
    <Pressable
      testID={`escalation-row-${task.id}`}
      onPress={() => onPress(task)}
      style={({ pressed }) => [styles.escalationRow, !isLast && styles.escalationRowDivider, pressed && { opacity: 0.75 }]}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={2} style={styles.escalationTitle}>{task.title}</Text>
        <Text numberOfLines={1} style={styles.escalationMeta}>
          {task.assigneeName ? `To ${task.assigneeName}` : "Unassigned"}
          {due ? <Text style={isTaskOverdue(task) ? styles.escalationOverdue : null}>{` · ${due}`}</Text> : null}
        </Text>
      </View>
      <Pressable
        testID={`escalate-${task.id}`}
        onPress={() => onEscalate(task)}
        disabled={busy}
        hitSlop={6}
        style={({ pressed }) => [styles.escalateButton, pressed && { opacity: 0.8 }]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={colors.onBrandPrimary} />
        ) : (
          <>
            <Ionicons name="arrow-up-circle-outline" size={15} color={colors.onBrandPrimary} />
            <Text style={styles.escalateButtonText}>Escalate</Text>
          </>
        )}
      </Pressable>
    </Pressable>
  );
}

export function TaskRow({
  task,
  canDelete = true,
  onPress,
  onToggle,
  onDelete,
  onPostpone,
  listsById,
  isLast,
  showDetails = true,
  showTime = true,
  hideDueDate = false,
  selectionMode = false,
  selected = false,
  onLongPress,
  onSelect,
  assigneeInitials,
  styles,
  colors,
}: {
  task: Task;
  /** Short names of who the task is assigned to, e.g. "SM" — shown in Other → All. */
  assigneeInitials?: string;
  canDelete?: boolean;
  onPress: (task: Task) => void;
  onToggle: () => void;
  onDelete: () => void;
  onPostpone?: (task: Task) => void;
  listsById: TaskList[];
  isLast?: boolean;
  showDetails?: boolean;
  showTime?: boolean;
  hideDueDate?: boolean;
  /** Multi-select: taps toggle selection and swipes are off. */
  selectionMode?: boolean;
  selected?: boolean;
  onLongPress?: (task: Task) => void;
  onSelect?: (task: Task) => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const isOverdue = isTaskOverdue(task);
  const isRepeating =
    (!!task.recurrence && task.recurrence !== "none") ||
    !!task.recurrenceId ||
    !!task.recurrenceRule ||
    task.source === "recurring_series" ||
    (Array.isArray(task.repeatDays) && task.repeatDays.length > 0);
  // The pan responder is created once, so it reads the current mode through a ref.
  const selectionModeRef = useRef(selectionMode);
  useEffect(() => {
    selectionModeRef.current = selectionMode;
  }, [selectionMode]);

  const dueDateLabel = useMemo(() => {
    if (!task.due_date) return null;
    const parsed = parseTaskDate(task.due_date);
    if (!parsed) return null;
    const today = new Date();
    const tomorrow = addDays(today, 1);
    if (isSameDay(parsed, today)) return "Today";
    if (isSameDay(parsed, tomorrow)) return "Tomorrow";
    return format(parsed, "d MMM");
  }, [task.due_date]);

  // Due date text color: red if overdue, blue (#3B82F6 / brandPrimary) if scheduled
  const dateColor = (() => {
    if (task.completed || !task.due_date) return null;
    if (isOverdue) return "#EF4444";
    return colors.brandPrimary || "#3B82F6";
  })();

  const latestRemark = useMemo(() => {
    // 1. Check task.actions (ActivityAction[])
    if (Array.isArray(task.actions) && task.actions.length > 0) {
      const sorted = [...task.actions].sort((a, b) => {
        const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tB - tA;
      });

      const actionWithRemark = sorted.find(
        (a) => typeof a.remarks === "string" && a.remarks.trim().length > 0
      );
      if (actionWithRemark && actionWithRemark.remarks) {
        return actionWithRemark.remarks.trim();
      }
    }

    // 2. Check task.auditLogs if present
    if (Array.isArray(task.auditLogs) && task.auditLogs.length > 0) {
      const sorted = [...task.auditLogs].sort((a: any, b: any) => {
        const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tB - tA;
      });
      const logWithRemark = sorted.find(
        (l: any) =>
          (typeof l.remarks === "string" && l.remarks.trim().length > 0) ||
          (typeof l.reason === "string" && l.reason.trim().length > 0)
      );
      if (logWithRemark) {
        const rem = logWithRemark.remarks || logWithRemark.reason;
        if (typeof rem === "string" && rem.trim().length > 0) {
          return rem.trim();
        }
      }
    }

    // 3. Direct remarks field if present on task object
    if (typeof (task as any).remarks === "string" && (task as any).remarks.trim().length > 0) {
      return (task as any).remarks.trim();
    }

    // 4. Fallback: check if task.notes has [Remark (...)]: ...
    if (typeof task.notes === "string" && task.notes.includes("[Remark")) {
      const remarkMatches = [...task.notes.matchAll(/\[Remark\s*(\([^)]*\))?\]:\s*([^\n]+)/gi)];
      if (remarkMatches.length > 0) {
        const last = remarkMatches[remarkMatches.length - 1];
        if (last && last[2]) {
          return last[2].trim();
        }
      }
    }

    return null;
  }, [task.actions, task.auditLogs, (task as any).remarks, task.notes]);

  const escalatorNames = peopleInitials(task.escalators);
  const informerNames = peopleInitials(task.informers);
  const hasSubline = Boolean(latestRemark || escalatorNames || informerNames);

  const checkScale = useRef(new Animated.Value(1)).current;
  const translateX = useRef(new Animated.Value(0)).current;

  const handleCheck = () => {
    Animated.sequence([
      Animated.timing(checkScale, {
        toValue: 0.65,
        duration: 90,
        useNativeDriver: true,
      }),
      Animated.spring(checkScale, {
        toValue: 1,
        friction: 4,
        tension: 200,
        useNativeDriver: true,
      }),
    ]).start();
    void playPopSound();
    onToggle();
  };

  const hasHapticCrossed = useRef(false);

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gestureState) => {
        if (selectionModeRef.current) return false;
        if (!canDelete && gestureState.dx < -12) return false;
        return Math.abs(gestureState.dx) > 12 && Math.abs(gestureState.dy) < 15;
      },
      onPanResponderGrant: () => {
        hasHapticCrossed.current = false;
      },
      onPanResponderMove: (_, gestureState) => {
        if (!canDelete && gestureState.dx < 0) {
          translateX.setValue(0);
          return;
        }
        translateX.setValue(gestureState.dx);
        if (Math.abs(gestureState.dx) > 80 && !hasHapticCrossed.current) {
          hasHapticCrossed.current = true;
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        } else if (Math.abs(gestureState.dx) < 70) {
          hasHapticCrossed.current = false;
        }
      },
      onPanResponderRelease: (_, gestureState) => {
        const SWIPE_THRESHOLD = 80;
        if (gestureState.dx > SWIPE_THRESHOLD) {
          // Swipe Right -> Complete Task
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          Animated.timing(translateX, {
            toValue: 400,
            duration: 180,
            useNativeDriver: true,
          }).start(() => {
            handleCheck();
            translateX.setValue(0);
          });
        } else if (gestureState.dx < -SWIPE_THRESHOLD && canDelete) {
          // Swipe Left -> Delete Task
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          Animated.timing(translateX, {
            toValue: -400,
            duration: 180,
            useNativeDriver: true,
          }).start(() => {
            onDelete();
            translateX.setValue(0);
          });
        } else {
          // Spring back
          Animated.spring(translateX, {
            toValue: 0,
            friction: 7,
            tension: 140,
            useNativeDriver: true,
          }).start();
        }
      },
    })
  ).current;

  const leftOpacity = translateX.interpolate({
    inputRange: [0, 40, 90],
    outputRange: [0, 0.5, 1],
    extrapolate: "clamp",
  });

  const rightOpacity = translateX.interpolate({
    inputRange: [-90, -40, 0],
    outputRange: [1, 0.5, 0],
    extrapolate: "clamp",
  });

  const leftScale = translateX.interpolate({
    inputRange: [0, 90],
    outputRange: [0.6, 1.1],
    extrapolate: "clamp",
  });

  const rightScale = translateX.interpolate({
    inputRange: [-90, 0],
    outputRange: [1.1, 0.6],
    extrapolate: "clamp",
  });

  return (
    <View style={styles.swipeContainer}>
      {/* Left Action (Swipe Right -> Complete) */}
      <Animated.View style={[styles.swipeActionLeft, { opacity: leftOpacity }]}>
        <Animated.View style={{ transform: [{ scale: leftScale }], flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Ionicons name="checkmark-circle" size={22} color="#FFFFFF" />
          <Text style={styles.swipeActionText}>{task.completed ? "Uncomplete" : "Complete"}</Text>
        </Animated.View>
      </Animated.View>

      {/* Right Action (Swipe Left -> Delete) */}
      {canDelete ? (
        <Animated.View style={[styles.swipeActionRight, { opacity: rightOpacity }]}>
          <Animated.View style={{ transform: [{ scale: rightScale }], flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={styles.swipeActionText}>Delete</Text>
            <Ionicons name="trash" size={20} color="#FFFFFF" />
          </Animated.View>
        </Animated.View>
      ) : null}

      {/* Main Task Row */}
      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.taskRow,
          isLast && styles.taskRowLast,
          { transform: [{ translateX }], backgroundColor: colors.surface },
          selected && styles.rowSelected,
        ]}
      >
        <Pressable
          testID={`task-row-${task.id}`}
          onPress={() => (selectionMode ? onSelect?.(task) : onPress(task))}
          onLongPress={onLongPress ? () => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
            onLongPress(task);
          } : undefined}
          delayLongPress={350}
          style={({ pressed }) => [
            styles.taskRowInner,
            pressed && styles.rowPressed,
            hasSubline ? { alignItems: "flex-start" } : null,
          ]}
        >
          {/* Checkbox with bounce */}
          {selectionMode ? (
            <Pressable
              testID={`select-${task.id}`}
              onPress={() => onSelect?.(task)}
              style={[styles.checkboxTouch, hasSubline ? { marginTop: 1 } : null]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected }}
            >
              <View style={[styles.selectCircle, selected && styles.selectCircleOn]}>
                {selected ? <Ionicons name="checkmark" size={13} color="#FFFFFF" /> : null}
              </View>
            </Pressable>
          ) : (
          <Pressable
            testID={`toggle-${task.id}`}
            onPress={handleCheck}
            style={[styles.checkboxTouch, hasSubline ? { marginTop: 1 } : null]}
          >
            <Animated.View style={[styles.checkbox, task.completed && styles.checkboxDone, { transform: [{ scale: checkScale }] }]}>
              {task.completed ? <Ionicons name="checkmark" size={11} color="#FFFFFF" /> : null}
            </Animated.View>
          </Pressable>
          )}

          {/* Main Content (Title & Latest Remark) */}
          <View style={styles.taskContent}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              {isRepeating ? (
                <Ionicons
                  name="repeat"
                  size={15}
                  color={task.completed ? colors.muted : colors.brandPrimary}
                />
              ) : null}
              <Text style={[styles.taskTitle, task.completed && styles.taskDone, { flex: 1 }]} numberOfLines={1}>
                {task.title}
              </Text>
            </View>
            {latestRemark ? (
              <View style={styles.taskRemarkRow}>
                <Ionicons
                  name="chatbubble-ellipses-outline"
                  size={12}
                  color={colors.muted}
                  style={styles.taskRemarkIcon}
                />
                <Text style={[styles.taskRemarkText, task.completed && styles.taskRemarkDone]}>
                  {latestRemark}
                </Text>
              </View>
            ) : null}
            {escalatorNames || informerNames ? (
              <View style={[styles.taskRemarkRow, { gap: 10 }]} testID={`task-roles-${task.id}`}>
                {([
                  ["Escalator", "arrow-up-circle-outline", escalatorNames],
                  ["Informer", "eye-outline", informerNames],
                ] as const).map(([label, icon, names]) =>
                  names ? (
                    <View key={label} style={{ flexDirection: "row", alignItems: "flex-start", gap: 4, flexShrink: 1 }}>
                      <Ionicons
                        name={icon}
                        size={12}
                        color={task.completed ? colors.muted : colors.brandPrimary}
                        style={styles.taskRemarkIcon}
                      />
                      <Text
                        style={[styles.taskRemarkText, { flex: 0, flexShrink: 1 }, task.completed && styles.taskRemarkDone]}
                        numberOfLines={1}
                      >
                        {label}: {names}
                      </Text>
                    </View>
                  ) : null
                )}
              </View>
            ) : null}
          </View>

          {/* Right: assignee initials (Other → All) */}
          {assigneeInitials ? (
            <View
              style={[
                {
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 10,
                  backgroundColor: colors.brandPrimary + "1A",
                  marginLeft: 6,
                  marginRight: 6,
                },
                hasSubline ? { marginTop: 1 } : null,
              ]}
            >
              <Text
                style={{ fontSize: 11, fontWeight: "700", color: colors.brandPrimary, letterSpacing: 0.3 }}
                numberOfLines={1}
              >
                {assigneeInitials}
              </Text>
            </View>
          ) : null}

          {/* Right: Date */}
          {dueDateLabel && !hideDueDate ? (
            <Text
              style={[
                styles.taskDateText,
                { color: dateColor || colors.brandPrimary },
                hasSubline ? { marginTop: 1 } : null,
              ]}
              numberOfLines={1}
            >
              {dueDateLabel}
            </Text>
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}

