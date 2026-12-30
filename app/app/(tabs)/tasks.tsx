import { addDays, format } from "date-fns";
import { router } from "expo-router";
import { FollowingView } from "@/src/components/following-view";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, BackHandler, Modal, Pressable, RefreshControl, ScrollView, Text, View, Share } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";


import { SkeletonTaskList } from "@/src/components/skeleton-task-card";
import { useTabAddAction } from "@/src/components/tab-add-action";
import { ClockWidget } from "@/src/components/clock-widget";
import { AssigneeModal, TaskComposer, type ComposerKind } from "@/src/components/task-composer";
import { setOpenTaskListener } from "@/src/features/tasks/open-task";
import { RescheduleSheet, type RescheduleRequest } from "@/src/features/tasks/reschedule-sheet";
import { BulkActionBar, reportBulkResult, runBulk, SelectionHeader } from "@/src/features/tasks/bulk-actions";
import { ConfirmDeleteModal } from "@/src/components/confirm-delete-modal";
import { ConfirmSignOutModal } from "@/src/components/confirm-sign-out-modal";
import { TaskDetailModal } from "@/src/components/task-detail-modal";
import { TaskEditModal } from "@/src/components/task-edit-modal";
import { NotificationsModal } from "@/src/components/notifications-modal";
import { PostponeActivityModal } from "@/src/components/postpone-activity-modal";
import { useApp } from "@/src/app-context";
import { useTheme } from "@/src/theme";
import type { Task } from "@/src/types";
import { playPopSound } from "@/src/utils/sound";
import { parseTaskDate, getTaskTimestamp, getUpcomingTaskTimestamp, formatTaskDueDateDisplay } from "@/src/utils/date-utils";
import { Ionicons, SMART_LISTS, getTaskAssigneeIds, EXPANDED_PAGE, type SmartKey, type Selection } from "@/src/features/tasks/shared";
import { isTaskInSmartWindow, SCOPE_SMART_KEYS, isTaskOverdue, isTaskForToday, isTaskForNext7Days, isTaskCompletedToday, filterActiveTasks, filterCompletedTasks } from "@/src/features/tasks/task-filters";
import { useStyles } from "@/src/features/tasks/styles";
import { EmptyState, ReminderCard, EscalationRow, TaskRow } from "@/src/features/tasks/task-rows";
import { DrawerSheet, MenuSheet } from "@/src/features/tasks/drawer";
import { EmployeeSearchModal, TaskFilterModal, TaskViewOptionsModal, TaskArrangeModal } from "@/src/features/tasks/task-modals";


export default function TasksScreen() {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const {
    user,
    tasks,
    reminders,
    lists,
    assignableUsers,
    toggleTask,
    deleteTask,
    editTask,
    postponeTask,
    dismissReminder,
    signOut,
    deleteList,
    notifications,
    unreadNotificationCount,
    todayAttendance,
    refresh,
    loading,
    loadEscalations,
    escalateTask,
  } = useApp();
  const [clockModal, setClockModal] = useState(false);
  const [composer, setComposer] = useState<ComposerKind | null>(null);
  // The "+" in the tab bar opens this screen's composer while it is focused.
  useTabAddAction(() => setComposer("task"));
  const inboxList = useMemo(() => lists.find((item) => item.system), [lists]);
  const [selection, setSelection] = useState<Selection>({ kind: "smart", key: "today" });
  const [allDatesScope, setAllDatesScope] = useState<"all" | "mine" | "other">("mine");
  const [selectedOtherAssignee, setSelectedOtherAssignee] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  // "Informed & Escalations" is a view inside this screen so it shares the header and sidebar.
  const [showFollowing, setShowFollowing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notificationsModal, setNotificationsModal] = useState(false);

  // Tasks where I am an escalator. They are not part of `tasks`, so they are fetched on their
  // own and shown as an Escalations section in the Today and Next 7 Days views.
  const [escalationTasks, setEscalationTasks] = useState<Task[]>([]);
  // Collapse / "view more" are remembered per view (keyed by selection) instead of reset in an effect.
  const [escalationsCollapsedFor, setEscalationsCollapsedFor] = useState<string | null>(null);
  const [escalationsExpandedFor, setEscalationsExpandedFor] = useState<string | null>(null);
  const [escalationDetail, setEscalationDetail] = useState<Task | null>(null);
  const [escalatingId, setEscalatingId] = useState<string | null>(null);
  // Ref so the effects below don't re-run every time the context value is rebuilt.
  const loadEscalationsRef = useRef(loadEscalations);
  useEffect(() => {
    loadEscalationsRef.current = loadEscalations;
  }, [loadEscalations]);
  const showsEscalations =
    !showFollowing && selection.kind === "smart" && (selection.key === "today" || selection.key === "next7");

  const reloadEscalations = useCallback(async () => {
    setEscalationTasks(await loadEscalationsRef.current());
  }, []);

  useEffect(() => {
    if (!showsEscalations || !user?.id) return;
    void reloadEscalations();
    const timer = setInterval(() => void reloadEscalations(), 20000);
    return () => clearInterval(timer);
  }, [showsEscalations, user?.id, reloadEscalations]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([refresh(), showsEscalations ? reloadEscalations() : Promise.resolve()]);
    } finally {
      setRefreshing(false);
    }
  }, [refresh, showsEscalations, reloadEscalations]);

  // Periodic background refresh every 20s so new tasks from planner frontend appear automatically
  useEffect(() => {
    const timer = setInterval(() => {
      void refresh();
    }, 20000);
    return () => clearInterval(timer);
  }, [refresh]);

  // Menu action modals
  const [filterModal, setFilterModal] = useState(false);
  const [viewOptionsModal, setViewOptionsModal] = useState(false);
  const [arrangeModal, setArrangeModal] = useState(false);
  const [employeeSearchModal, setEmployeeSearchModal] = useState(false);

  // Filters & Arrange state
  const [filterPriority, setFilterPriority] = useState<string>("all");
  const [filterAssignee, setFilterAssignee] = useState<string>("all");
  const [arrangeBy, setArrangeBy] = useState<"due_date" | "priority" | "title" | "created">("created");

  // Next 7 Days is a date-range view: default to due date ascending whenever it is opened
  const selectionKey = selection.kind === "smart" ? selection.key : `list:${selection.id}`;
  useEffect(() => {
    if (selectionKey === "next7") setArrangeBy("due_date");
  }, [selectionKey]);

  // View Options state
  const [showOverdueSection, setShowOverdueSection] = useState(true);
  const [showTodaySection, setShowTodaySection] = useState(true);
  const [showCompletedSection, setShowCompletedSection] = useState(false);
  const [showDetails, setShowDetails] = useState(true);
  const [showTime, setShowTime] = useState(true);

  const displayName = useMemo(() => {
    if (!user) return "User";
    if (user.name && user.name.trim() && user.name !== "Preview") return user.name.trim();
    const full = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim();
    if (full) return full;
    if (user.email) {
      const handle = user.email.split("@")[0];
      return handle.charAt(0).toUpperCase() + handle.slice(1);
    }
    return "User";
  }, [user]);

  const [detailTaskId, setDetailTaskId] = useState<string | null>(null);
  const detailTask = useMemo(() => tasks.find((t) => t.id === detailTaskId) ?? null, [tasks, detailTaskId]);
  const setDetailTask = useCallback((t: Task | null) => setDetailTaskId(t ? t.id : null), []);
  // A tapped push notification opens its task here (it shows once the task is in the list).
  useEffect(() => {
    setOpenTaskListener((id) => setDetailTaskId(id));
    return () => setOpenTaskListener(null);
  }, []);
  const canDeleteTask = useCallback(
    (t: Task) =>
      Boolean(
        user?.id &&
          (t.createdById === user.id ||
            t.createdBy?.id === user.id ||
            t.assignedById === user.id ||
            user.role === "ADMIN")
      ),
    [user]
  );
  const [editModalTask, setEditModalTask] = useState<Task | null>(null);
  const [postponeModalTask, setPostponeModalTask] = useState<Task | null>(null);
  // A task opened from Notifications returns to the list (same scroll spot) once its
  // details — and any edit/postpone opened from them — are closed.
  const returnToNotificationsRef = useRef(false);
  useEffect(() => {
    if (!returnToNotificationsRef.current || detailTask || editModalTask || postponeModalTask) return;
    returnToNotificationsRef.current = false;
    setNotificationsModal(true);
  }, [detailTask, editModalTask, postponeModalTask]);
  const [toast, setToast] = useState<{ visible: boolean; taskId: string | null; action: "completed" | "restored" }>({ visible: false, taskId: null, action: "completed" });
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const canSeeOtherTasks = user?.role === "ADMIN" || user?.role === "TL" || user?.role === "PM";

  const isTaskMine = useCallback(
    (t: Task) => {
      if (!user?.id) return true;
      const ids = getTaskAssigneeIds(t);
      if (ids.length > 0) {
        return ids.includes(user.id);
      }
      return Boolean(t.createdById === user.id || t.createdBy?.id === user.id);
    },
    [user?.id]
  );

  const hasOtherAssignee = useCallback(
    (t: Task) => {
      if (!user?.id) return false;
      const ids = getTaskAssigneeIds(t);
      if (ids.length > 0) {
        return ids.some((id) => id !== user.id);
      }
      if (t.createdById && t.createdById !== user.id) return true;
      if (t.createdBy?.id && t.createdBy.id !== user.id) return true;
      if (t.assigneeName && (!user.name || t.assigneeName !== user.name)) return true;
      return false;
    },
    [user?.id, user?.name]
  );

  const isTaskOther = useCallback(
    (t: Task) => {
      if (!user?.id) return false;
      if (!hasOtherAssignee(t)) return false;

      if (selectedOtherAssignee) {
        const ids = getTaskAssigneeIds(t);
        if (ids.includes(selectedOtherAssignee)) return true;

        const name = t.assignee ? `${t.assignee.firstName ?? ""} ${t.assignee.lastName ?? ""}`.trim() : t.assigneeName;
        if (name === selectedOtherAssignee) return true;

        if (Array.isArray(t.assignees) && t.assignees.some((a) => a.id === selectedOtherAssignee || a.name === selectedOtherAssignee)) {
          return true;
        }

        const creatorName = t.createdBy ? `${t.createdBy.firstName ?? ""} ${t.createdBy.lastName ?? ""}`.trim() : t.createdByName;
        if (t.createdById === selectedOtherAssignee || t.createdBy?.id === selectedOtherAssignee || creatorName === selectedOtherAssignee) {
          return true;
        }

        if (t.assignedById === selectedOtherAssignee || t.assignedByName === selectedOtherAssignee) {
          return true;
        }

        return false;
      }

      return true;
    },
    [user?.id, selectedOtherAssignee, hasOtherAssignee]
  );

  /** The people other than me that a task is assigned to (falls back to its creator). */
  const getOtherAssigneesOfTask = useCallback(
    (t: Task): { id: string; name: string }[] => {
      const assignedList: { id: string; name: string }[] = [];
      const seenForThisTask = new Set<string>();

      if (Array.isArray(t.assignees) && t.assignees.length > 0) {
        for (const a of t.assignees) {
          const aid = a?.id ?? (a as any)?.userId;
          if (!aid || aid === user?.id || seenForThisTask.has(aid)) continue;
          seenForThisTask.add(aid);
          assignedList.push({ id: aid, name: a.name || a.email || "Unknown" });
        }
      }

      if (Array.isArray(t.assigneeIds) && t.assigneeIds.length > 0) {
        for (const aid of t.assigneeIds) {
          if (!aid || aid === user?.id || seenForThisTask.has(aid)) continue;
          seenForThisTask.add(aid);
          const u = assignableUsers.find((usr) => usr.id === aid);
          const name = u ? `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email : "Unknown";
          assignedList.push({ id: aid, name });
        }
      }

      if (t.assignee && t.assignee.id && t.assignee.id !== user?.id && !seenForThisTask.has(t.assignee.id)) {
        seenForThisTask.add(t.assignee.id);
        const name = `${t.assignee.firstName ?? ""} ${t.assignee.lastName ?? ""}`.trim() || t.assignee.email || t.assigneeName || "Unknown";
        assignedList.push({ id: t.assignee.id, name });
      }

      const singleAid = t.assigneeId || t.assignee_id;
      if (singleAid && singleAid !== user?.id && !seenForThisTask.has(singleAid)) {
        seenForThisTask.add(singleAid);
        const u = assignableUsers.find((usr) => usr.id === singleAid);
        const name = u ? `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email : t.assigneeName || "Unknown";
        assignedList.push({ id: singleAid, name });
      }

      if (assignedList.length === 0 && t.assigneeName && (!user?.name || t.assigneeName !== user.name)) {
        assignedList.push({ id: t.assigneeName, name: t.assigneeName });
      }

      if (assignedList.length === 0 && t.createdById && t.createdById !== user?.id) {
        const creatorName = (t.createdBy ? `${t.createdBy.firstName ?? ""} ${t.createdBy.lastName ?? ""}`.trim() || t.createdBy.email : t.createdByName) || "Unknown";
        assignedList.push({ id: t.createdById, name: creatorName });
      }

      return assignedList;
    },
    [user?.id, user?.name, assignableUsers]
  );

  /** Initials of a task's other assignees, e.g. "SM" or "SM, HS", shown in Other → All. */
  const getAssigneeInitials = useCallback(
    (t: Task): string | undefined => {
      const list = getOtherAssigneesOfTask(t);
      if (list.length === 0) return undefined;
      const initials = list.map((a) => {
        const words = a.name.replace(/@.*$/, "").split(/[\s._-]+/).filter(Boolean);
        if (words.length === 0) return "?";
        const first = words[0][0] ?? "";
        const last = words.length > 1 ? words[words.length - 1][0] ?? "" : words[0][1] ?? "";
        return (first + last).toUpperCase();
      });
      return initials.length > 2 ? `${initials.slice(0, 2).join(", ")} +${initials.length - 2}` : initials.join(", ");
    },
    [getOtherAssigneesOfTask]
  );

  const showAssigneeInitials = canSeeOtherTasks && allDatesScope === "other" && !selectedOtherAssignee;

  const otherAssignees = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const t of tasks) {
      if (t.completed) continue;
      if (!isTaskInSmartWindow(t, selection)) continue;
      if (!hasOtherAssignee(t)) continue;

      for (const a of getOtherAssigneesOfTask(t)) {
        const existing = map.get(a.id);
        if (existing) {
          existing.count++;
        } else {
          map.set(a.id, { id: a.id, name: a.name, count: 1 });
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks, selection, hasOtherAssignee, getOtherAssigneesOfTask]);

  const activeListDoc = selection.kind === "list" ? lists.find((item) => item.id === selection.id) : null;
  const activeSmart = selection.kind === "smart" ? SMART_LISTS.find((item) => item.key === selection.key) : null;
  const headerTitle = useMemo(() => {
    if (selection.kind === "list") return activeListDoc?.name ?? "Tasks";
    if (selection.key === "today" || selection.key === "tomorrow" || selection.key === "next7") {
      if (canSeeOtherTasks && allDatesScope === "other" && selectedOtherAssignee) {
        const found = otherAssignees.find(
          (a) => a.id === selectedOtherAssignee || a.name === selectedOtherAssignee
        );
        return found?.name ?? selectedOtherAssignee;
      }
      return selection.key === "today" ? "Today" : activeSmart?.label ?? "Tasks";
    }
    if (selection.key === "all") {
      if (canSeeOtherTasks && allDatesScope === "other" && selectedOtherAssignee) {
        const found = otherAssignees.find(
          (a) => a.id === selectedOtherAssignee || a.name === selectedOtherAssignee
        );
        return found?.name ?? selectedOtherAssignee;
      }
      return "All Tasks";
    }
    if (selection.key === "recurring") return "Recurring";
    return activeSmart?.label ?? "Tasks";
  }, [selection, activeListDoc, activeSmart, canSeeOtherTasks, allDatesScope, selectedOtherAssignee, otherAssignees]);

  const { assignedToMeCount, otherCount } = useMemo(() => {
    let mine = 0;
    let other = 0;
    for (const t of tasks) {
      if (t.completed) continue;
      if (!isTaskInSmartWindow(t, selection)) continue;
      if (isTaskMine(t)) {
        mine++;
      }
      if (hasOtherAssignee(t)) {
        other++;
      }
    }
    return { assignedToMeCount: mine, otherCount: other };
  }, [tasks, selection, isTaskMine, hasOtherAssignee]);

  const composerDefaultAssigneeIds = useMemo(() => {
    return [];
  }, []);

  const activeTasks = useMemo(() => {
    let result = filterActiveTasks(tasks, selection, user?.id);

    // If not ADMIN or TL, always force "mine"
    const effectiveScope = canSeeOtherTasks ? allDatesScope : "mine";

    if (effectiveScope === "mine") {
      result = result.filter(isTaskMine);
    } else if (effectiveScope === "other") {
      result = result.filter(isTaskOther);
    }

    // Filter by Priority
    if (filterPriority !== "all") {
      result = result.filter((t) => (t.priority || "none").toLowerCase() === filterPriority);
    }

    // Filter by Assignee
    if (filterAssignee !== "all") {
      result = result.filter((t) => {
        const name = t.assignee ? `${t.assignee.firstName ?? ""} ${t.assignee.lastName ?? ""}`.trim() : t.assigneeName;
        const matchesId =
          t.assigneeId === filterAssignee ||
          t.assignee_id === filterAssignee ||
          t.assignee?.id === filterAssignee ||
          getTaskAssigneeIds(t).includes(filterAssignee);
        const matchesName =
          name === filterAssignee ||
          (Array.isArray(t.assignees) && t.assignees.some((a) => a.name === filterAssignee));
        return matchesName || matchesId;
      });
    }

    // Overdue tasks should always appear on top
    const sortWithOverdueOnTop = (arr: Task[], compareFn: (a: Task, b: Task) => number) => {
      return [...arr].sort((a, b) => {
        const aOver = isTaskOverdue(a);
        const bOver = isTaskOverdue(b);
        if (aOver && !bOver) return -1;
        if (!aOver && bOver) return 1;
        return compareFn(a, b);
      });
    };

    // Arrange / Sort
    if (arrangeBy === "priority") {
      const pRank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, none: 0 };
      result = sortWithOverdueOnTop(result, (a, b) => (pRank[(b.priority || "none").toLowerCase()] ?? 0) - (pRank[(a.priority || "none").toLowerCase()] ?? 0));
    } else if (arrangeBy === "title") {
      result = sortWithOverdueOnTop(result, (a, b) => a.title.localeCompare(b.title));
    } else if (arrangeBy === "created") {
      result = sortWithOverdueOnTop(result, (a, b) => getTaskTimestamp(b) - getTaskTimestamp(a));
    } else {
      result = sortWithOverdueOnTop(result, (a, b) => getUpcomingTaskTimestamp(a) - getUpcomingTaskTimestamp(b));
    }

    return result;
  }, [
    tasks,
    selection,
    user?.id,
    canSeeOtherTasks,
    allDatesScope,
    isTaskMine,
    isTaskOther,
    filterPriority,
    filterAssignee,
    arrangeBy,
  ]);

  const { overdueTasks, regularTasks } = useMemo(() => {
    if (selection.kind === "smart" && selection.key === "completed") {
      return { overdueTasks: [], regularTasks: activeTasks };
    }
    const overdue: Task[] = [];
    const regular: Task[] = [];
    for (const t of activeTasks) {
      if (isTaskOverdue(t)) {
        overdue.push(t);
      } else {
        regular.push(t);
      }
    }
    return { overdueTasks: overdue, regularTasks: regular };
  }, [activeTasks, selection]);

  const completedTasks = useMemo(() => {
    let result = filterCompletedTasks(tasks, selection);
    const effectiveScope = canSeeOtherTasks ? allDatesScope : "mine";
    if (effectiveScope === "mine") {
      result = result.filter(isTaskMine);
    } else if (effectiveScope === "other") {
      result = result.filter(isTaskOther);
    }
    return result;
  }, [tasks, selection, canSeeOtherTasks, allDatesScope, isTaskMine, isTaskOther]);

  // For Today view: Today's tasks and Completed Marked Today
  const todayTasks = useMemo(() => {
    if (selection.kind === "smart" && selection.key === "today") {
      return regularTasks.filter(isTaskForToday);
    }
    return regularTasks;
  }, [regularTasks, selection]);

  const completedTodayTasks = useMemo(() => {
    let result = tasks.filter(isTaskCompletedToday);
    const effectiveScope = canSeeOtherTasks ? allDatesScope : "mine";

    if (selection.kind === "smart" && selection.key === "today") {
      if (effectiveScope === "mine") {
        result = result.filter(isTaskMine);
      } else if (effectiveScope === "other") {
        result = result.filter(isTaskOther);
      }
    }
    return result;
  }, [tasks, selection, canSeeOtherTasks, allDatesScope, isTaskMine, isTaskOther]);

  // Expanded sections render in pages so hundreds of cards never mount at once.
  const [expandedCount, setExpandedCount] = useState(EXPANDED_PAGE);
  const [showAllOverdue, setShowAllOverdue] = useState(false);
  const [showAllRegular, setShowAllRegular] = useState(false);
  const [showAllToday, setShowAllToday] = useState(false);
  const [showAllCompletedToday, setShowAllCompletedToday] = useState(false);

  useEffect(() => {
    setShowAllOverdue(false);
    setShowAllRegular(false);
    setShowAllToday(false);
    setShowAllCompletedToday(false);
  }, [selection, allDatesScope, selectedOtherAssignee]);

  // Default open rule for Today view:
  // Overdue and Today stay open by default; Completed is collapsed by default
  useEffect(() => {
    if (selection.kind === "smart" && selection.key === "today") {
      setShowOverdueSection(true);
      setShowTodaySection(true);
      setShowCompletedSection(false);
    }
  }, [selection, allDatesScope, selectedOtherAssignee]);

  useEffect(() => {
    if (!showAllOverdue && !showAllRegular && !showAllToday && !showAllCompletedToday) setExpandedCount(EXPANDED_PAGE);
  }, [showAllOverdue, showAllRegular, showAllToday, showAllCompletedToday]);

  const displayedOverdueTasks = useMemo(() => {
    return showAllOverdue ? overdueTasks.slice(0, expandedCount) : overdueTasks.slice(0, 5);
  }, [overdueTasks, showAllOverdue, expandedCount]);

  const displayedRegularTasks = useMemo(() => {
    return showAllRegular ? regularTasks.slice(0, expandedCount) : regularTasks.slice(0, 5);
  }, [regularTasks, showAllRegular, expandedCount]);

  const displayedTodayTasks = useMemo(() => {
    return showAllToday ? todayTasks.slice(0, expandedCount) : todayTasks.slice(0, 5);
  }, [todayTasks, showAllToday, expandedCount]);

  const displayedCompletedTodayTasks = useMemo(() => {
    return showAllCompletedToday ? completedTodayTasks.slice(0, expandedCount) : completedTodayTasks.slice(0, 5);
  }, [completedTodayTasks, showAllCompletedToday, expandedCount]);

  // Pending escalation tasks inside the active view's date window, earliest due first.
  const escalationSectionTasks = useMemo(() => {
    if (!showsEscalations || selection.kind !== "smart") return [];
    const inWindow =
      selection.key === "today" ? (t: Task) => isTaskOverdue(t) || isTaskForToday(t) : isTaskForNext7Days;
    const due = (t: Task) => parseTaskDate(t.due_date ?? "")?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return escalationTasks
      .filter((t) => !t.completed && String(t.status || "PENDING").toUpperCase() === "PENDING" && inWindow(t))
      .sort((a, b) => due(a) - due(b));
  }, [escalationTasks, showsEscalations, selection]);

  const showEscalationSection = escalationsCollapsedFor !== selectionKey;
  const showAllEscalations = escalationsExpandedFor === selectionKey;
  const displayedEscalationTasks = showAllEscalations ? escalationSectionTasks : escalationSectionTasks.slice(0, 5);

  const confirmEscalate = (task: Task) => {
    Alert.alert("Escalate task", `Notify the creator and assignees that "${task.title}" needs attention?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Escalate",
        style: "destructive",
        onPress: async () => {
          setEscalatingId(task.id);
          try {
            await escalateTask(task);
            await reloadEscalations();
            Alert.alert("Escalated", "The task owners have been notified.");
          } catch (err: any) {
            Alert.alert("Could not escalate", err?.message || "Please try again.");
          } finally {
            setEscalatingId(null);
          }
        },
      },
    ]);
  };

  const handleShareList = async () => {
    setMenu(false);
    try {
      const itemsText = activeTasks.length
        ? activeTasks
            .map((t, idx) => `${idx + 1}. [ ] ${t.title}${t.due_date ? ` (${formatTaskDueDateDisplay(t.due_date)})` : ""}`)
            .join("\n")
        : "No tasks in this list.";
      const msg = `📋 ${headerTitle} (${activeTasks.length} tasks)\n\n${itemsText}\n\nShared via TickTrack`;
      await Share.share({
        message: msg,
        title: `${headerTitle} - Tasks`,
      });
    } catch {}
  };

  const firedReminders = useMemo(() => reminders.filter((item) => item.fired).slice(0, 3), [reminders]);
  const listCounts = useMemo(() => {
    const map: Record<string, number> = {};
    const effectiveScope = canSeeOtherTasks ? allDatesScope : "mine";
    const scopedTasks = effectiveScope === "mine"
      ? tasks.filter(isTaskMine)
      : effectiveScope === "other"
      ? tasks.filter(isTaskOther)
      : tasks;

    lists.forEach((list) => {
      map[list.id] = scopedTasks.filter(
        (task) =>
          !task.completed &&
          (task.list_id === list.id ||
            task.projectId === list.id ||
            (list.id === "inbox" && (!task.list_id || task.list_id === "inbox" || task.list_id === "personal" || task.list_id === "work")) ||
            (list.system && list.name.toLowerCase() === "inbox" && (!task.list_id || task.list_id === "inbox" || task.list_id === "personal" || task.list_id === "work")))
      ).length;
    });
    return map;
  }, [tasks, lists, canSeeOtherTasks, allDatesScope, isTaskMine, isTaskOther]);
  const smartCounts = useMemo(() => {
    const map: Record<SmartKey, number> = { today: 0, tomorrow: 0, next7: 0, all: 0, recurring: 0, completed: 0 };
    const effectiveScope = canSeeOtherTasks ? allDatesScope : "mine";
    const scopedTasks = effectiveScope === "mine"
      ? tasks.filter(isTaskMine)
      : effectiveScope === "other"
      ? tasks.filter(isTaskOther)
      : tasks;

    SMART_LISTS.forEach((sl) => { map[sl.key] = filterActiveTasks(scopedTasks, { kind: "smart", key: sl.key }, user?.id).length; });
    map.completed = scopedTasks.filter((t) => t.completed).length;
    return map;
  }, [tasks, canSeeOtherTasks, allDatesScope, isTaskMine, isTaskOther, user?.id]);

  const [signOutModal, setSignOutModal] = useState(false);

  const doSignOut = () => {
    setMenu(false);
    setSignOutModal(true);
  };

  const handleConfirmSignOut = async () => {
    setSignOutModal(false);
    await signOut();
    router.replace("/");
  };

  const [bulkBusy, setBulkBusy] = useState(false);
  const [reschedule, setReschedule] = useState<RescheduleRequest | null>(null);
  const askRescheduleDate = (title: string, message: string, onPick: (date: string) => void) =>
    setReschedule({ title, message, onPick });

  /** Moves every overdue task to a chosen date in one go. */
  const handlePressPostponeOverdue = () => {
    if (overdueTasks.length === 0) return;
    const targets = [...overdueTasks];
    askRescheduleDate(
      "Reschedule overdue",
      `Move ${targets.length} overdue ${targets.length === 1 ? "task" : "tasks"} to:`,
      async (date) => {
        setBulkBusy(true);
        try {
          const result = await runBulk(targets, (t) => postponeTask(t, { endDate: date }));
          await refresh();
          reportBulkResult("rescheduled", result);
        } finally {
          setBulkBusy(false);
        }
      },
    );
  };

  // ── Multi-select (long-press a task) ──────────────────────
  // Tied to the current list: switching lists drops the selection.
  const [bulkSelection, setBulkSelection] = useState<{ key: string; ids: string[] }>({ key: "", ids: [] });
  const selectedIds = useMemo(
    () => (bulkSelection.key === selectionKey ? bulkSelection.ids : []),
    [bulkSelection, selectionKey],
  );
  const selectionMode = selectedIds.length > 0;
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false);

  const selectableTasks = useMemo(() => {
    const isToday = selection.kind === "smart" && selection.key === "today";
    const pool = isToday ? [...overdueTasks, ...todayTasks] : activeTasks;
    return Array.from(new Map(pool.map((t) => [t.id, t])).values());
  }, [selection, overdueTasks, todayTasks, activeTasks]);
  const selectedTasks = useMemo(() => {
    const set = new Set(selectedIds);
    return tasks.filter((t) => set.has(t.id));
  }, [tasks, selectedIds]);

  const toggleSelected = useCallback((task: Task) => {
    setBulkSelection((cur) => {
      const ids = cur.key === selectionKey ? cur.ids : [];
      return { key: selectionKey, ids: ids.includes(task.id) ? ids.filter((id) => id !== task.id) : [...ids, task.id] };
    });
  }, [selectionKey]);
  const clearSelection = useCallback(() => setBulkSelection({ key: "", ids: [] }), []);

  useEffect(() => {
    if (!selectionMode) return undefined;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      clearSelection();
      return true;
    });
    return () => sub.remove();
  }, [selectionMode, clearSelection]);

  const runOnSelection = async (action: string, pick: (t: Task) => boolean, fn: (t: Task) => Promise<unknown>, reload = false) => {
    const targets = selectedTasks.filter(pick);
    const skipped = selectedTasks.filter((t) => !pick(t));
    if (!targets.length) {
      Alert.alert("Nothing to do", `None of the selected tasks can be ${action}.`);
      return;
    }
    setBulkBusy(true);
    try {
      const result = await runBulk(targets, fn);
      if (reload) await refresh();
      reportBulkResult(action, { ok: result.ok, failed: [...result.failed, ...skipped] });
      clearSelection();
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkComplete = () => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    void runOnSelection("completed", (t) => !t.completed, (t) => toggleTask(t));
  };
  const bulkReschedule = () =>
    askRescheduleDate("Reschedule", `Move ${selectedTasks.length} selected ${selectedTasks.length === 1 ? "task" : "tasks"} to:`, (date) =>
      void runOnSelection("rescheduled", (t) => !t.completed, (t) => postponeTask(t, { endDate: date }), true),
    );
  const bulkDelete = () => {
    const deletable = selectedTasks.filter(canDeleteTask);
    if (!deletable.length) {
      Alert.alert("Can't delete", "You can only delete tasks you created or assigned.");
      return;
    }
    const skippedNote = deletable.length < selectedTasks.length ? `\n\n${selectedTasks.length - deletable.length} selected task(s) you didn't create will be left as they are.` : "";
    Alert.alert(`Delete ${deletable.length} ${deletable.length === 1 ? "task" : "tasks"}?`, `This can't be undone.${skippedNote}`, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => void runOnSelection("deleted", canDeleteTask, (t) => deleteTask(t.id)) },
    ]);
  };
  const bulkReassign = (ids: string[]) => {
    if (!ids.length) return;
    void runOnSelection("reassigned", (t) => !t.completed && canDeleteTask(t), (t) => editTask(t, { assigneeIds: ids }), true);
  };

  /** Props every TaskRow needs for multi-select. */
  const selectProps = (task: Task) => ({
    selectionMode,
    selected: selectedIds.includes(task.id),
    onLongPress: toggleSelected,
    onSelect: toggleSelected,
  });

  const handleToggleTask = (task: Task, remarks?: string) => {
    const isCompleting = !task.completed;
    if (isCompleting) {
      playPopSound();
      setShowCompletedSection(true);
    }
    void toggleTask(task, remarks);

    setToast({ visible: true, taskId: task.id, action: isCompleting ? "completed" : "restored" });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast((prev) => ({ ...prev, visible: false }));
    }, 4000);
  };

  const handleUndo = () => {
    if (toast.taskId) {
      const currentTask = tasks.find((t) => t.id === toast.taskId);
      if (currentTask) {
        playPopSound();
        void toggleTask(currentTask);
      }
      setToast({ visible: false, taskId: null, action: "completed" });
    }
  };

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [deletingList, setDeletingList] = useState(false);

  const handleDeleteList = (listId: string, listName: string) => {
    setDeleteTarget({ id: listId, name: listName });
  };

  const isCompletedSmartKey = selection.kind === "smart" && selection.key === "completed";

  const drawerSheet = (
    <DrawerSheet
      visible={drawer}
      selection={selection}
    followingActive={showFollowing}
      lists={lists}
      listCounts={listCounts}
      smartCounts={smartCounts}
      allDatesScope={allDatesScope}
      assignedToMeCount={assignedToMeCount}
      otherCount={otherCount}
      userName={displayName}
      userEmail={user?.email ?? ""}
      onSelectSmart={(key) => {
        setShowFollowing(false);
        setSelection({ kind: "smart", key });
        if (key === "all") {
          setAllDatesScope("mine");
          setSelectedOtherAssignee(null);
        }
        setDrawer(false);
      }}
      onSelectAllDatesScope={(scope) => {
        setShowFollowing(false);
        setSelection({ kind: "smart", key: "all" });
        setAllDatesScope(scope);
        setSelectedOtherAssignee(null);
        setDrawer(false);
      }}
      onSelectList={(id) => { setShowFollowing(false); setSelection({ kind: "list", id }); setDrawer(false); }}
      onDeleteList={(id, name) => handleDeleteList(id, name)}
      onNavigateInsights={() => { setDrawer(false); router.push("/insights"); }}
      onNavigateFollowing={() => { setDrawer(false); setShowFollowing(true); }}
      onClose={() => setDrawer(false)}
      styles={styles}
      colors={colors}
    />
  );

  const escalationSection =
    escalationSectionTasks.length > 0 ? (
      <View style={styles.simpleSectionCard}>
        <Pressable
          testID="toggle-escalation-section"
          onPress={() => setEscalationsCollapsedFor(showEscalationSection ? selectionKey : null)}
          style={[styles.simpleSectionHeader, showEscalationSection && styles.simpleSectionHeaderExpanded]}
        >
          <Text style={styles.simpleSectionTitle}>Escalations</Text>
          <View style={styles.simpleSectionRight}>
            <Text style={styles.simpleSectionCount}>{escalationSectionTasks.length}</Text>
            <Ionicons name={showEscalationSection ? "chevron-down" : "chevron-forward"} size={16} color={colors.muted} />
          </View>
        </Pressable>

        {showEscalationSection ? (
          <View style={styles.simpleSectionBody}>
            {displayedEscalationTasks.map((task, index) => (
              <EscalationRow
                key={task.id}
                task={task}
                busy={escalatingId === task.id}
                onPress={setEscalationDetail}
                onEscalate={confirmEscalate}
                isLast={index === displayedEscalationTasks.length - 1 && escalationSectionTasks.length <= 5}
                styles={styles}
                colors={colors}
              />
            ))}
            {escalationSectionTasks.length > 5 ? (
              <Pressable
                testID="toggle-all-escalations"
                onPress={() => setEscalationsExpandedFor(showAllEscalations ? null : selectionKey)}
                style={styles.viewMoreButton}
              >
                <Text style={styles.viewMoreButtonText}>
                  {showAllEscalations ? "Show less" : `View more (${escalationSectionTasks.length - 5} more)`}
                </Text>
                <Ionicons name={showAllEscalations ? "chevron-up" : "chevron-down"} size={15} color={colors.brandPrimary} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    ) : null;

  if (showFollowing) {
    return (
      <View style={styles.screen}>
        <View style={[styles.headerBar, { paddingTop: insets.top + 6 }]}>
          <Pressable testID="open-drawer" onPress={() => setDrawer(true)} style={styles.iconButton}>
            <Ionicons name="menu" size={24} color={colors.onSurface} />
          </Pressable>
          <Text style={styles.headerTitle} numberOfLines={1}>Informed & Escalations</Text>
        </View>
        <FollowingView />
        {drawerSheet}
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      {selectionMode ? (
        <View style={{ paddingTop: insets.top, backgroundColor: colors.brandTertiary }}>
          <SelectionHeader
            count={selectedIds.length}
            allSelected={selectableTasks.length > 0 && selectableTasks.every((t) => selectedIds.includes(t.id))}
            onCancel={clearSelection}
            onSelectAll={() => {
              const all = selectableTasks.every((t) => selectedIds.includes(t.id));
              setBulkSelection({ key: selectionKey, ids: all ? [] : selectableTasks.map((t) => t.id) });
            }}
            styles={styles}
            colors={colors}
          />
        </View>
      ) : (
      <View style={[styles.headerBar, { paddingTop: insets.top + 6 }]}>
        <Pressable testID="open-drawer" onPress={() => setDrawer(true)} style={styles.iconButton}>
          <Ionicons name="menu" size={24} color={colors.onSurface} />
        </Pressable>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {activeListDoc ? `${activeListDoc.emoji} ${activeListDoc.name}` : headerTitle}
        </Text>
        {activeListDoc && !activeListDoc.system ? (
          <Pressable
            testID="delete-active-list"
            onPress={() => handleDeleteList(activeListDoc.id, activeListDoc.name)}
            style={styles.iconButton}
          >
            <Ionicons name="trash-outline" size={20} color={colors.error} />
          </Pressable>
        ) : null}
        <Pressable
          testID="manual-refresh-btn"
          onPress={handleRefresh}
          disabled={refreshing}
          style={styles.iconButton}
          hitSlop={6}
        >
          <Ionicons
            name={refreshing ? "sync" : "refresh-outline"}
            size={21}
            color={refreshing ? colors.brandPrimary : colors.onSurface}
          />
        </Pressable>
        {/* Clock in / out header button */}
        <Pressable
          testID="open-clock-btn"
          onPress={() => setClockModal(true)}
          style={[styles.iconButton, { position: "relative" }]}
          hitSlop={6}
        >
          <Ionicons
            name={
              todayAttendance?.checkOut
                ? "time"
                : todayAttendance?.checkIn
                ? "time"
                : "time-outline"
            }
            size={22}
            color={
              todayAttendance?.checkOut
                ? "#10B981"
                : todayAttendance?.checkIn
                ? colors.brandPrimary
                : colors.onSurface
            }
          />
          {!todayAttendance ? (
            <View
              style={{
                position: "absolute",
                top: 7,
                right: 7,
                width: 7,
                height: 7,
                borderRadius: 3.5,
                backgroundColor: "#F59E0B",
              }}
            />
          ) : todayAttendance.checkIn && !todayAttendance.checkOut ? (
            <View
              style={{
                position: "absolute",
                top: 7,
                right: 7,
                width: 7,
                height: 7,
                borderRadius: 3.5,
                backgroundColor: "#10B981",
              }}
            />
          ) : null}
        </Pressable>
        <Pressable
          testID="open-notifications-btn"
          onPress={() => setNotificationsModal(true)}
          style={[styles.iconButton, { position: "relative" }]}
          hitSlop={6}
        >
          <Ionicons name="notifications-outline" size={22} color={colors.onSurface} />
          {unreadNotificationCount > 0 ? (
            <View style={styles.notificationBadge}>
              <Text style={styles.notificationBadgeText}>
                {unreadNotificationCount > 99 ? "99+" : unreadNotificationCount}
              </Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable testID="open-menu" onPress={() => setMenu(true)} style={styles.iconButton}>
          <Ionicons name="ellipsis-vertical" size={22} color={colors.onSurface} />
        </Pressable>
      </View>
      )}

      {/* Scope Selector inside All Dates: Assigned to me | Other (ADMIN and TL only) */}
      {canSeeOtherTasks && selection.kind === "smart" && SCOPE_SMART_KEYS.includes(selection.key) ? (
        <View style={styles.allDatesScopeContainer}>
          <View style={styles.allDatesSegmentedControl}>
            <Pressable
              testID="scope-mine"
              onPress={() => {
                setAllDatesScope("mine");
                setSelectedOtherAssignee(null);
              }}
              style={[
                styles.scopeSegment,
                allDatesScope === "mine" && styles.scopeSegmentActive,
              ]}
            >
              <Text
                style={[
                  styles.scopeSegmentText,
                  allDatesScope === "mine" && styles.scopeSegmentTextActive,
                ]}
                numberOfLines={1}
              >
                Assigned to me
              </Text>
              <View
                style={[
                  styles.scopeBadge,
                  allDatesScope === "mine" && styles.scopeBadgeActive,
                ]}
              >
                <Text
                  style={[
                    styles.scopeBadgeText,
                    allDatesScope === "mine" && styles.scopeBadgeTextActive,
                  ]}
                >
                  {assignedToMeCount}
                </Text>
              </View>
            </Pressable>

            <Pressable
              testID="scope-other"
              onPress={() => setAllDatesScope("other")}
              style={[
                styles.scopeSegment,
                allDatesScope === "other" && styles.scopeSegmentActive,
              ]}
            >
              <Text
                style={[
                  styles.scopeSegmentText,
                  allDatesScope === "other" && styles.scopeSegmentTextActive,
                ]}
              >
                Other
              </Text>
              <View
                style={[
                  styles.scopeBadge,
                  allDatesScope === "other" && styles.scopeBadgeActive,
                ]}
              >
                <Text
                  style={[
                    styles.scopeBadgeText,
                    allDatesScope === "other" && styles.scopeBadgeTextActive,
                  ]}
                >
                  {otherCount}
                </Text>
              </View>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Top Filter Bar: Select by employee name or All */}
      {canSeeOtherTasks && selection.kind === "smart" && SCOPE_SMART_KEYS.includes(selection.key) && allDatesScope === "other" && otherAssignees.length > 0 ? (
        <View style={styles.assigneeFilterBar}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.assigneeFilterScroll}
          >
            {/* Search Button to quickly find employee if list is long */}
            <Pressable
              testID="filter-other-search-btn"
              onPress={() => setEmployeeSearchModal(true)}
              style={styles.assigneeSearchBtn}
            >
              <Ionicons name="search" size={13} color={colors.brandPrimary} />
              <Text style={styles.assigneeSearchBtnText}>Search</Text>
            </Pressable>

            {/* All option */}
            <Pressable
              testID="filter-other-all"
              onPress={() => setSelectedOtherAssignee(null)}
              style={[
                styles.assigneeChip,
                !selectedOtherAssignee && styles.assigneeChipActive,
              ]}
            >
              <Ionicons
                name="people"
                size={14}
                color={!selectedOtherAssignee ? colors.brandPrimary : colors.muted}
              />
              <Text
                style={[
                  styles.assigneeChipText,
                  !selectedOtherAssignee && styles.assigneeChipTextActive,
                ]}
              >
                All
              </Text>
              <Text
                style={[
                  styles.assigneeChipCount,
                  !selectedOtherAssignee && styles.assigneeChipCountActive,
                ]}
              >
                {otherCount}
              </Text>
            </Pressable>

            {/* Individual employees with active tasks */}
            {otherAssignees.map((assignee) => {
              const isSelected = selectedOtherAssignee === assignee.id;
              return (
                <Pressable
                  key={assignee.id}
                  testID={`filter-other-${assignee.id}`}
                  onPress={() => setSelectedOtherAssignee(isSelected ? null : assignee.id)}
                  style={[
                    styles.assigneeChip,
                    isSelected && styles.assigneeChipActive,
                  ]}
                >
                  <Ionicons
                    name="person"
                    size={13}
                    color={isSelected ? colors.brandPrimary : colors.muted}
                  />
                  <Text
                    style={[
                      styles.assigneeChipText,
                      isSelected && styles.assigneeChipTextActive,
                    ]}
                  >
                    {assignee.name}
                  </Text>
                  <Text
                    style={[
                      styles.assigneeChipCount,
                      isSelected && styles.assigneeChipCountActive,
                    ]}
                  >
                    {assignee.count}
                  </Text>
                  {isSelected ? (
                    <Ionicons name="close-circle" size={14} color={colors.brandPrimary} style={{ marginLeft: 2 }} />
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        testID="tasks-scroll"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handleRefresh}
            tintColor={colors.brandPrimary}
            colors={[colors.brandPrimary]}
          />
        }
      >
        {firedReminders.length ? (
          <View style={styles.remindersBlock} testID="reminders-block">
            <View style={styles.remindersHeader}>
              <Ionicons name="notifications" size={16} color={colors.warning} />
              <Text style={styles.sectionTitle}>Nudges</Text>
              <Text style={styles.count}>{firedReminders.length}</Text>
            </View>
            {firedReminders.map((reminder) => (
              <ReminderCard
                key={`${reminder.task_id}-${reminder.reminder_key}`}
                reminder={reminder}
                onDismiss={() => {
                  const task = tasks.find((item) => item.id === reminder.task_id);
                  if (task) void dismissReminder(task, reminder.reminder_key);
                }}
                styles={styles}
                colors={colors}
              />
            ))}
          </View>
        ) : null}

        {loading && tasks.length === 0 ? (
          <SkeletonTaskList count={6} />
        ) : (selection.kind === "smart" && selection.key === "today" ? (
          overdueTasks.length === 0 &&
          todayTasks.length === 0 &&
          completedTodayTasks.length === 0 &&
          escalationSectionTasks.length === 0
        ) : (
          activeTasks.length === 0 && completedTasks.length === 0 && escalationSectionTasks.length === 0
        )) ? (
          <EmptyState title={activeListDoc ? "No tasks" : activeSmart?.empty.title ?? "No tasks"} copy={activeListDoc ? "Captures all your tasks and ideas" : activeSmart?.empty.copy ?? ""} icon={activeListDoc?.emoji ?? null} styles={styles} colors={colors} />
        ) : (
          <>
            {/* Overdue Box on Top */}
            {overdueTasks.length > 0 ? (
              <View style={styles.simpleSectionCard}>
                <Pressable
                  testID="toggle-overdue-section"
                  onPress={() => setShowOverdueSection((val) => !val)}
                  style={[styles.simpleSectionHeader, showOverdueSection && styles.simpleSectionHeaderExpanded]}
                >
                  <Text style={styles.simpleSectionTitle}>Overdue</Text>
                  <View style={styles.simpleSectionRight}>
                    <Pressable
                      testID="postpone-all-overdue"
                      onPress={handlePressPostponeOverdue}
                      disabled={bulkBusy}
                      hitSlop={8}
                      style={[styles.postponeButton, bulkBusy && { opacity: 0.5 }]}
                      accessibilityLabel="Reschedule all overdue tasks"
                    >
                      <Text style={styles.postponeButtonText}>{bulkBusy ? "Moving…" : "Reschedule all"}</Text>
                    </Pressable>
                    <Text style={styles.simpleSectionCount}>{overdueTasks.length}</Text>
                    <Ionicons
                      name={showOverdueSection ? "chevron-down" : "chevron-forward"}
                      size={16}
                      color={colors.muted}
                    />
                  </View>
                </Pressable>

                {showOverdueSection ? (
                  <View style={styles.simpleSectionBody}>
                    {displayedOverdueTasks.map((task, index) => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        {...selectProps(task)}
                        assigneeInitials={showAssigneeInitials ? getAssigneeInitials(task) : undefined}
                        canDelete={canDeleteTask(task)}
                        onPress={(t) => setDetailTask(t)}
                        onToggle={() => handleToggleTask(task)}
                        onDelete={() => {
                          if (canDeleteTask(task)) deleteTask(task.id);
                        }}
                        onPostpone={(t) => setPostponeModalTask(t)}
                        listsById={lists}
                        isLast={index === displayedOverdueTasks.length - 1 && overdueTasks.length <= 5}
                        showDetails={showDetails}
                        showTime={showTime}
                        styles={styles}
                        colors={colors}
                      />
                    ))}
                    {showAllOverdue && overdueTasks.length > expandedCount ? (
                      <Pressable
                        testID="load-more-overdue"
                        onPress={() => setExpandedCount((c) => c + EXPANDED_PAGE)}
                        style={styles.viewMoreButton}
                      >
                        <Text style={styles.viewMoreButtonText}>{`Load more (${overdueTasks.length - expandedCount} left)`}</Text>
                      </Pressable>
                    ) : null}
                    {overdueTasks.length > 5 ? (
                      <Pressable
                        testID="toggle-all-overdue"
                        onPress={() => setShowAllOverdue((prev) => !prev)}
                        style={styles.viewMoreButton}
                      >
                        <Text style={styles.viewMoreButtonText}>
                          {showAllOverdue
                            ? "Show less"
                            : `View more (${overdueTasks.length - 5} more)`}
                        </Text>
                        <Ionicons
                          name={showAllOverdue ? "chevron-up" : "chevron-down"}
                          size={15}
                          color={colors.brandPrimary}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : null}

            {selection.kind === "smart" && selection.key === "today" ? (
              <>
                {/* Today's Tasks Group */}
                {todayTasks.length > 0 ? (
                  <View style={styles.simpleSectionCard}>
                    <Pressable
                      testID="toggle-today-section"
                      onPress={() => setShowTodaySection((val) => !val)}
                      style={[styles.simpleSectionHeader, showTodaySection && styles.simpleSectionHeaderExpanded]}
                    >
                      <Text style={styles.simpleSectionTitle}>Today</Text>
                      <View style={styles.simpleSectionRight}>
                        <Text style={styles.simpleSectionCount}>{todayTasks.length}</Text>
                        <Ionicons
                          name={showTodaySection ? "chevron-down" : "chevron-forward"}
                          size={16}
                          color={colors.muted}
                        />
                      </View>
                    </Pressable>

                    {showTodaySection ? (
                      <View style={styles.simpleSectionBody}>
                        {displayedTodayTasks.map((task, index) => (
                          <TaskRow
                            key={task.id}
                            task={task}
                            {...selectProps(task)}
                            assigneeInitials={showAssigneeInitials ? getAssigneeInitials(task) : undefined}
                            canDelete={canDeleteTask(task)}
                            onPress={(t) => setDetailTask(t)}
                            onToggle={() => handleToggleTask(task)}
                            onDelete={() => {
                              if (canDeleteTask(task)) deleteTask(task.id);
                            }}
                            onPostpone={(t) => setPostponeModalTask(t)}
                            listsById={lists}
                            isLast={index === displayedTodayTasks.length - 1 && todayTasks.length <= 5}
                            hideDueDate
                            showDetails={showDetails}
                            showTime={showTime}
                            styles={styles}
                            colors={colors}
                          />
                        ))}
                        {showAllToday && todayTasks.length > expandedCount ? (
                          <Pressable
                            testID="load-more-today"
                            onPress={() => setExpandedCount((c) => c + EXPANDED_PAGE)}
                            style={styles.viewMoreButton}
                          >
                            <Text style={styles.viewMoreButtonText}>{`Load more (${todayTasks.length - expandedCount} left)`}</Text>
                          </Pressable>
                        ) : null}
                        {todayTasks.length > 5 ? (
                          <Pressable
                            testID="toggle-all-today"
                            onPress={() => setShowAllToday((prev) => !prev)}
                            style={styles.viewMoreButton}
                          >
                            <Text style={styles.viewMoreButtonText}>
                              {showAllToday
                                ? "Show less"
                                : `View more (${todayTasks.length - 5} more)`}
                            </Text>
                            <Ionicons
                              name={showAllToday ? "chevron-up" : "chevron-down"}
                              size={15}
                              color={colors.brandPrimary}
                            />
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                ) : null}

                {escalationSection}

                {/* Completed Marked Today Section (at the last) */}
                {completedTodayTasks.length > 0 ? (
                  <View style={styles.simpleSectionCard}>
                    <Pressable
                      testID="toggle-completed-today-section"
                      onPress={() => setShowCompletedSection((val) => !val)}
                      style={[styles.simpleSectionHeader, showCompletedSection && styles.simpleSectionHeaderExpanded]}
                    >
                      <Text style={styles.simpleSectionTitle}>Completed</Text>
                      <View style={styles.simpleSectionRight}>
                        <Text style={styles.simpleSectionCount}>{completedTodayTasks.length}</Text>
                        <Ionicons
                          name={showCompletedSection ? "chevron-down" : "chevron-forward"}
                          size={16}
                          color={colors.muted}
                        />
                      </View>
                    </Pressable>

                    {showCompletedSection ? (
                      <View style={styles.simpleSectionBody}>
                        {displayedCompletedTodayTasks.map((task, index) => (
                          <TaskRow
                            key={task.id}
                            task={task}
                            {...selectProps(task)}
                            assigneeInitials={showAssigneeInitials ? getAssigneeInitials(task) : undefined}
                            canDelete={canDeleteTask(task)}
                            onPress={(t) => setDetailTask(t)}
                            onToggle={() => handleToggleTask(task)}
                            onDelete={() => {
                              if (canDeleteTask(task)) deleteTask(task.id);
                            }}
                            listsById={lists}
                            isLast={index === displayedCompletedTodayTasks.length - 1 && completedTodayTasks.length <= 5}
                            showDetails={showDetails}
                            showTime={showTime}
                            styles={styles}
                            colors={colors}
                          />
                        ))}
                        {showAllCompletedToday && completedTodayTasks.length > expandedCount ? (
                          <Pressable
                            testID="load-more-completed-today"
                            onPress={() => setExpandedCount((c) => c + EXPANDED_PAGE)}
                            style={styles.viewMoreButton}
                          >
                            <Text style={styles.viewMoreButtonText}>{`Load more (${completedTodayTasks.length - expandedCount} left)`}</Text>
                          </Pressable>
                        ) : null}
                        {completedTodayTasks.length > 5 ? (
                          <Pressable
                            testID="toggle-all-completed-today"
                            onPress={() => setShowAllCompletedToday((prev) => !prev)}
                            style={styles.viewMoreButton}
                          >
                            <Text style={styles.viewMoreButtonText}>
                              {showAllCompletedToday
                                ? "Show less"
                                : `View more (${completedTodayTasks.length - 5} more)`}
                            </Text>
                            <Ionicons
                              name={showAllCompletedToday ? "chevron-up" : "chevron-down"}
                              size={15}
                              color={colors.brandPrimary}
                            />
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </>
            ) : (
              <>
              {/* Regular Tasks Group for other views */}
              {regularTasks.length > 0 ? (
                <View style={styles.cardGroup}>
                  {displayedRegularTasks.map((task, index) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      {...selectProps(task)}
                      assigneeInitials={showAssigneeInitials ? getAssigneeInitials(task) : undefined}
                      canDelete={canDeleteTask(task)}
                      onPress={(t) => setDetailTask(t)}
                      onToggle={() => handleToggleTask(task)}
                      onDelete={() => {
                        if (canDeleteTask(task)) deleteTask(task.id);
                      }}
                      onPostpone={(t) => setPostponeModalTask(t)}
                      listsById={lists}
                      isLast={index === displayedRegularTasks.length - 1 && regularTasks.length <= 5}
                      hideDueDate={selection.kind === "smart" && selection.key === "tomorrow"}
                      showDetails={showDetails}
                      showTime={showTime}
                      styles={styles}
                      colors={colors}
                    />
                  ))}
                  {showAllRegular && regularTasks.length > expandedCount ? (
                    <Pressable
                      testID="load-more-regular"
                      onPress={() => setExpandedCount((c) => c + EXPANDED_PAGE)}
                      style={styles.viewMoreButton}
                    >
                      <Text style={styles.viewMoreButtonText}>{`Load more (${regularTasks.length - expandedCount} left)`}</Text>
                    </Pressable>
                  ) : null}
                  {regularTasks.length > 5 ? (
                    <Pressable
                      testID="toggle-all-regular"
                      onPress={() => setShowAllRegular((prev) => !prev)}
                      style={styles.viewMoreButton}
                    >
                      <Text style={styles.viewMoreButtonText}>
                        {showAllRegular
                          ? "Show less"
                          : `View more (${regularTasks.length - 5} more)`}
                      </Text>
                      <Ionicons
                        name={showAllRegular ? "chevron-up" : "chevron-down"}
                        size={12}
                        color={colors.brandPrimary}
                      />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              {escalationSection}
              </>
            )}
          </>
        )}
      </ScrollView>

      {/* Undo Banner on Bottom Left */}
      {selectionMode ? (
        <BulkActionBar
          count={selectedIds.length}
          busy={bulkBusy}
          onComplete={bulkComplete}
          onReschedule={bulkReschedule}
          onReassign={() => setBulkAssignOpen(true)}
          onDelete={bulkDelete}
          bottomInset={insets.bottom + 78}
          styles={styles}
          colors={colors}
        />
      ) : null}
      <RescheduleSheet request={reschedule} onClose={() => setReschedule(null)} />
      <AssigneeModal
        visible={bulkAssignOpen}
        title={`Reassign ${selectedIds.length} ${selectedIds.length === 1 ? "task" : "tasks"}`}
        assignableUsers={assignableUsers}
        selectedIds={[]}
        onSelect={bulkReassign}
        onClose={() => setBulkAssignOpen(false)}
      />

      {!selectionMode && toast.visible && toast.taskId ? (
        <View style={[styles.undoToast, { bottom: insets.bottom + 70 }]}>
          <Ionicons name="checkmark-circle" size={18} color={colors.success} />
          <Text style={styles.undoToastText} numberOfLines={1}>
            {toast.action === "completed" ? "Completed" : "Restored"}
          </Text>
          <Pressable testID="undo-button" onPress={handleUndo} style={styles.undoButton}>
            <Text style={styles.undoButtonText}>Undo</Text>
          </Pressable>
        </View>
      ) : null}


      <TaskComposer
        kind={composer}
        onClose={() => setComposer(null)}
        defaultDue={selection.kind === "smart" && (selection.key === "today" || selection.key === "tomorrow") ? format(selection.key === "today" ? new Date() : addDays(new Date(), 1), "yyyy-MM-dd") : undefined}
        defaultListId={selection.kind === "list" ? selection.id : inboxList?.id ?? null}
        defaultAssigneeIds={composerDefaultAssigneeIds}
      />

      {drawerSheet}

      <MenuSheet
        visible={menu}
        onSignOut={doSignOut}
        onClose={() => setMenu(false)}
        onOpenVoice={() => { setMenu(false); setComposer("voice"); }}
        onOpenFilter={() => { setMenu(false); setFilterModal(true); }}
        onOpenViewOptions={() => { setMenu(false); setViewOptionsModal(true); }}
        onOpenArrange={() => { setMenu(false); setArrangeModal(true); }}
        onShareList={handleShareList}
        styles={styles}
        colors={colors}
      />

      <EmployeeSearchModal
        visible={employeeSearchModal}
        onClose={() => setEmployeeSearchModal(false)}
        employees={otherAssignees}
        selectedId={selectedOtherAssignee}
        onSelect={(id) => setSelectedOtherAssignee(id)}
        totalCount={otherCount}
        styles={styles}
        colors={colors}
      />

      <TaskFilterModal
        visible={filterModal}
        filterPriority={filterPriority}
        setFilterPriority={setFilterPriority}
        filterAssignee={filterAssignee}
        setFilterAssignee={setFilterAssignee}
        assignees={
          otherAssignees.length > 0 || (user && assignedToMeCount > 0)
            ? [
                ...(user && assignedToMeCount > 0 ? [{ id: user.id, name: `${displayName} (Me)`, count: assignedToMeCount }] : []),
                ...otherAssignees.map((a) => ({ id: a.id, name: a.name, count: a.count })),
              ]
            : assignableUsers.map((u) => ({
                id: u.id,
                name: `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email,
              }))
        }
        onClose={() => setFilterModal(false)}
        styles={styles}
        colors={colors}
      />

      <TaskViewOptionsModal
        visible={viewOptionsModal}
        showCompletedSection={showCompletedSection}
        setShowCompletedSection={setShowCompletedSection}
        showDetails={showDetails}
        setShowDetails={setShowDetails}
        showTime={showTime}
        setShowTime={setShowTime}
        onClose={() => setViewOptionsModal(false)}
        styles={styles}
        colors={colors}
      />

      <TaskArrangeModal
        visible={arrangeModal}
        arrangeBy={arrangeBy}
        setArrangeBy={setArrangeBy}
        onClose={() => setArrangeModal(false)}
        styles={styles}
        colors={colors}
      />

      <ConfirmDeleteModal
        visible={Boolean(deleteTarget)}
        title={deleteTarget ? `Delete "${deleteTarget.name}"?` : "Delete list?"}
        message="Are you sure you want to delete this list? Tasks in this list will remain available in All Dates."
        loading={deletingList}
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          setDeletingList(true);
          try {
            if (selection.kind === "list" && selection.id === deleteTarget.id) {
              setSelection({ kind: "smart", key: "all" });
            }
            await deleteList(deleteTarget.id);
          } finally {
            setDeletingList(false);
            setDeleteTarget(null);
          }
        }}
      />

      <TaskDetailModal
        task={detailTask}
        visible={Boolean(detailTask)}
        onClose={() => setDetailTask(null)}
        onToggle={handleToggleTask}
        onDelete={deleteTask}
        onPostpone={(t) => setPostponeModalTask(t)}
        onEdit={(t) => setEditModalTask(t)}
        lists={lists}
      />
      {/* Escalation tasks belong to other people, so their detail view is read-only. */}
      <TaskDetailModal
        task={escalationDetail}
        visible={Boolean(escalationDetail)}
        onClose={() => setEscalationDetail(null)}
        onToggle={() => {}}
        onDelete={() => {}}
        onPostpone={() => {}}
        onEdit={() => {}}
        lists={lists}
      />
      <TaskEditModal
        task={editModalTask}
        visible={Boolean(editModalTask)}
        onClose={() => setEditModalTask(null)}
        onSave={editTask}
      />
      <PostponeActivityModal
        task={postponeModalTask}
        visible={Boolean(postponeModalTask)}
        onClose={() => setPostponeModalTask(null)}
        onPostponed={() => {
          setPostponeModalTask(null);
          void refresh();
        }}
      />
      <ConfirmSignOutModal
        visible={signOutModal}
        onClose={() => setSignOutModal(false)}
        onConfirm={handleConfirmSignOut}
      />
      <NotificationsModal
        visible={notificationsModal}
        onClose={() => setNotificationsModal(false)}
        onSelectTask={(task) => {
          returnToNotificationsRef.current = true;
          setNotificationsModal(false);
          setDetailTask(task);
        }}
      />
      {/* Clock in / out modal */}
      {clockModal && (
        <Modal
          visible={clockModal}
          animationType="fade"
          transparent
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={() => setClockModal(false)}
        >
          <Pressable onPress={() => setClockModal(false)} style={styles.modalBackdrop}>
            <Pressable onPress={() => {}} style={{ width: "100%", maxWidth: 360 }}>
              <ClockWidget variant="card" onClose={() => setClockModal(false)} />
            </Pressable>
          </Pressable>
        </Modal>
      )}
    </View>
  );
}
