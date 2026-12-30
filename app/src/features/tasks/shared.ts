import { Ionicons as BaseIonicons } from "@expo/vector-icons";
import { type ComponentType } from "react";
import { ColorValue } from "react-native";
import type { Task } from "@/src/types";

export const isImageUri = (url?: string | null) => {
  if (!url) return false;
  return url.startsWith("file://") || url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:");
};

export type LooseIconProps = { name: string; size: number; color?: ColorValue; style?: any };
export const Ionicons = BaseIonicons as unknown as ComponentType<LooseIconProps>;

export const REMINDER_LABELS: Record<string, string> = {
  on_due: "At due time",
  "1_hour_before": "1 hour before",
  "1_day_before": "1 day before",
  "3_days_before": "3 days before",
};
export const PRIORITY_LABELS: Record<string, string> = { low: "Low", medium: "Medium", high: "High" };

export type SmartKey = "today" | "tomorrow" | "next7" | "all" | "recurring" | "completed";
export type SmartList = { key: SmartKey; label: string; icon: string; hint: string; empty: { title: string; copy: string } };

export const SMART_LISTS: SmartList[] = [
  { key: "today", label: "Today", icon: "sunny-outline", hint: "Due today & overdue", empty: { title: "You're all clear for today", copy: "Enjoy the calm or capture a fresh idea." } },
  { key: "tomorrow", label: "Tomorrow", icon: "partly-sunny-outline", hint: "Due tomorrow", empty: { title: "Nothing lined up tomorrow", copy: "A soft landing awaits." } },
  { key: "next7", label: "Next 7 Days", icon: "calendar-outline", hint: "Due in the next week", empty: { title: "A gentle week ahead", copy: "Plan what matters when you're ready." } },
  { key: "completed", label: "Completed", icon: "checkmark-done-outline", hint: "Recently finished", empty: { title: "No wins yet", copy: "Every finished task will land here." } },
];

export type Selection = { kind: "smart"; key: SmartKey } | { kind: "list"; id: string };

export const getTaskAssigneeIds = (t: Task): string[] => {
  const ids = new Set<string>();
  if (Array.isArray(t.assigneeIds)) {
    for (const id of t.assigneeIds) {
      if (id) ids.add(String(id));
    }
  }
  if (Array.isArray(t.assignees)) {
    for (const a of t.assignees) {
      const aid = a?.id ?? (a as any)?.userId;
      if (aid) ids.add(String(aid));
    }
  }
  if (t.assigneeId) ids.add(String(t.assigneeId));
  if (t.assignee_id) ids.add(String(t.assignee_id));
  if (t.assignee?.id) ids.add(String(t.assignee.id));
  return Array.from(ids);
};

export const EXPANDED_PAGE = 30;
