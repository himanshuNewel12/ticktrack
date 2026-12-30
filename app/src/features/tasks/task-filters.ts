import { addDays, isSameDay, startOfDay } from "date-fns";
import type { Task } from "@/src/types";
import { parseTaskDate, getTaskTimestamp } from "@/src/utils/date-utils";
import { type Selection, type SmartKey } from "./shared";

export function isTaskOverdue(task: Task): boolean {
  if (task.completed || !task.due_date) return false;
  const parsed = parseTaskDate(task.due_date);
  if (!parsed) return false;
  return parsed.getTime() < startOfDay(new Date()).getTime();
}

export function isTaskForToday(task: Task): boolean {
  if (task.completed) return false;
  const now = new Date();
  const today = startOfDay(now);
  if (!task.due_date) {
    const createdTime = task.created_at || task.createdAt;
    if (createdTime) {
      const createdDate = startOfDay(new Date(createdTime));
      return createdDate.getTime() <= today.getTime();
    }
    return true;
  }
  const parsed = parseTaskDate(task.due_date);
  if (!parsed) return true;
  return startOfDay(parsed).getTime() === today.getTime();
}

export const SCOPE_SMART_KEYS: SmartKey[] = ["all", "today", "tomorrow", "next7"];

// Whether a task falls inside the date window of the active smart list, used for scope (mine/other) counts.
export function isTaskInSmartWindow(task: Task, selection: Selection): boolean {
  if (selection.kind !== "smart") return true;
  switch (selection.key) {
    case "today":
      return isTaskOverdue(task) || isTaskForToday(task);
    case "tomorrow":
      return isTaskForTomorrow(task);
    case "next7":
      return isTaskForNext7Days(task);
    default:
      return true;
  }
}

export function isTaskForTomorrow(task: Task): boolean {
  if (task.completed || !task.due_date) return false;
  const parsed = parseTaskDate(task.due_date);
  if (!parsed) return false;
  const tomorrow = startOfDay(addDays(new Date(), 1));
  return startOfDay(parsed).getTime() === tomorrow.getTime();
}

export function isTaskForNext7Days(task: Task): boolean {
  if (task.completed || !task.due_date) return false;
  const parsed = parseTaskDate(task.due_date);
  if (!parsed) return false;
  const now = new Date();
  const taskDate = startOfDay(parsed);
  const afterTomorrow = startOfDay(addDays(now, 2));
  const in7 = startOfDay(addDays(now, 7));
  return taskDate.getTime() >= afterTomorrow.getTime() && taskDate.getTime() <= in7.getTime();
}

export function isTaskLater(task: Task): boolean {
  if (task.completed || !task.due_date) return false;
  const parsed = parseTaskDate(task.due_date);
  if (!parsed) return false;
  const now = new Date();
  const taskDate = startOfDay(parsed);
  const in7 = startOfDay(addDays(now, 7));
  return taskDate.getTime() > in7.getTime();
}

export function isTaskCompletedToday(task: Task): boolean {
  if (!task.completed) return false;
  const today = startOfDay(new Date());

  // 1. Actions array check (audit logs / activity actions)
  if (Array.isArray(task.actions)) {
    const hasCompletedActionToday = task.actions.some((a) => {
      const isCompleteAction = (a.type || "").toUpperCase() === "COMPLETED";
      if (!isCompleteAction || !a.createdAt) return false;
      return isSameDay(new Date(a.createdAt), today);
    });
    if (hasCompletedActionToday) return true;
  }

  // 2. completedAt / completed_at timestamp
  const completedAt = task.completedAt || (task as any).completed_at;
  if (completedAt) {
    try {
      if (isSameDay(new Date(completedAt), today)) return true;
    } catch {}
  }

  // 3. updatedAt / updated_at timestamp
  const updatedAt = task.updatedAt || (task as any).updated_at;
  if (updatedAt) {
    try {
      if (isSameDay(new Date(updatedAt), today)) return true;
    } catch {}
  }

  // 4. Due date is today
  if (task.due_date) {
    const parsed = parseTaskDate(task.due_date);
    if (parsed && isSameDay(parsed, today)) return true;
  }

  // 5. endAt / startAt falls on today
  if (task.endAt) {
    try {
      if (isSameDay(new Date(task.endAt), today)) return true;
    } catch {}
  }
  if (task.startAt) {
    try {
      if (isSameDay(new Date(task.startAt), today)) return true;
    } catch {}
  }

  return false;
}

export function filterActiveTasks(tasks: Task[], selection: Selection, userId?: string): Task[] {
  let result: Task[] = [];
  if (selection.kind === "list") {
    result = tasks.filter(
      (task) =>
        !task.completed &&
        (task.list_id === selection.id ||
          task.projectId === selection.id ||
          (selection.id === "inbox" && (!task.list_id || task.list_id === "inbox" || task.list_id === "personal" || task.list_id === "work")))
    );
  } else {
    const now = new Date();
    const today = startOfDay(now);
    const tomorrow = startOfDay(addDays(now, 1));
    const in7 = startOfDay(addDays(now, 7));
    switch (selection.key) {
      case "today": {
        const seen = new Set<string>();
        result = tasks.filter((task) => {
          if (task.completed) return false;
          if (task.source === "recurring_series") return false;
          if (!isTaskOverdue(task) && !isTaskForToday(task)) return false;
          const dedupKey = `${task.title.trim().toLowerCase()}_${task.due_date?.slice(0, 10) || ""}`;
          if (task.id.startsWith("offline_") && seen.has(dedupKey)) return false;
          seen.add(dedupKey);
          return true;
        });
        break;
      }
      case "tomorrow":
        result = tasks.filter((task) => !task.completed && task.source !== "recurring_series" && isTaskForTomorrow(task));
        break;
      case "next7":
        result = tasks.filter((task) => !task.completed && task.source !== "recurring_series" && isTaskForNext7Days(task));
        break;
      case "all":
        result = tasks.filter((task) => !task.completed && task.source !== "recurring_series");
        break;
      case "recurring":
        result = tasks.filter((task) => {
          if (task.completed) return false;
          return (
            task.source === "recurring_series" ||
            (task.recurrence && task.recurrence !== "none") ||
            Boolean(task.repeatDays && task.repeatDays.length > 0)
          );
        });
        break;
      case "completed":
        result = tasks.filter((task) => task.completed);
        break;
      default:
        result = [];
    }
  }
  return result.sort((a, b) => {
    const aOver = isTaskOverdue(a);
    const bOver = isTaskOverdue(b);
    if (aOver && !bOver) return -1;
    if (!aOver && bOver) return 1;
    return getTaskTimestamp(b) - getTaskTimestamp(a);
  });
}

export function filterCompletedTasks(tasks: Task[], selection: Selection): Task[] {
  let result: Task[] = [];
  if (selection.kind === "list") {
    result = tasks.filter(
      (task) =>
        task.completed &&
        (task.list_id === selection.id ||
          task.projectId === selection.id ||
          (selection.id === "inbox" && (!task.list_id || task.list_id === "inbox" || task.list_id === "personal" || task.list_id === "work")))
    );
  } else {
    const now = new Date();
    const today = startOfDay(now);
    const tomorrow = startOfDay(addDays(now, 1));
    const in7 = startOfDay(addDays(now, 7));
    switch (selection.key) {
      case "today":
        result = tasks.filter((task) => isTaskCompletedToday(task));
        break;
      case "all":
      case "completed":
        result = tasks.filter((task) => task.completed);
        break;
      case "recurring":
        result = tasks.filter((task) => {
          if (!task.completed) return false;
          return (
            task.source === "recurring_series" ||
            (task.recurrence && task.recurrence !== "none") ||
            Boolean(task.repeatDays && task.repeatDays.length > 0)
          );
        });
        break;
      default:
        result = [];
    }
  }
  return result.sort((a, b) => getTaskTimestamp(b) - getTaskTimestamp(a));
}

