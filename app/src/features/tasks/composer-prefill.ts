import { useEffect, useState } from "react";

import { storage } from "@/src/utils/storage";

/** Values a template fills into the task composer. */
export type ComposerPrefill = {
  title?: string;
  notes?: string;
  priority?: "high" | "medium" | "low" | "none";
  assigneeIds?: string[];
  informerIds?: string[];
  escalatorIds?: string[];
  listId?: string | null;
  reminders?: string[];
  recurrence?: string;
  repeatDays?: number[];
  dueDate?: string | null; // yyyy-MM-dd
  dueTime?: string | null; // HH:mm
};

export type TaskTemplate = ComposerPrefill & { id: string; name: string; createdAt: string };

// ── Templates (stored on the device) ────────────────────────
const TEMPLATES_KEY = "ticktrack.taskTemplates.v1";
const subscribers = new Set<(t: TaskTemplate[]) => void>();
let cache: TaskTemplate[] | null = null;

async function loadTemplates(): Promise<TaskTemplate[]> {
  if (cache) return cache;
  const raw = await storage.getItem(TEMPLATES_KEY, "[]");
  try {
    const parsed = JSON.parse(typeof raw === "string" ? raw : "[]");
    cache = Array.isArray(parsed) ? parsed : [];
  } catch {
    cache = [];
  }
  return cache;
}

async function writeTemplates(next: TaskTemplate[]) {
  cache = next;
  subscribers.forEach((fn) => fn(next));
  await storage.setItem(TEMPLATES_KEY, JSON.stringify(next));
}

export async function saveTemplate(name: string, prefill: ComposerPrefill): Promise<TaskTemplate> {
  const current = await loadTemplates();
  const { dueDate: _d, dueTime: _t, ...rest } = prefill;
  const template: TaskTemplate = { ...rest, id: `tpl_${Date.now()}`, name: name.trim(), createdAt: new Date().toISOString() };
  // Same name replaces the old template instead of piling up duplicates.
  await writeTemplates([template, ...current.filter((t) => t.name.toLowerCase() !== template.name.toLowerCase())]);
  return template;
}

export async function deleteTemplate(id: string) {
  const current = await loadTemplates();
  await writeTemplates(current.filter((t) => t.id !== id));
}

export function useTaskTemplates(): TaskTemplate[] {
  const [templates, setTemplates] = useState<TaskTemplate[]>(cache ?? []);
  useEffect(() => {
    let alive = true;
    void loadTemplates().then((t) => alive && setTemplates(t));
    subscribers.add(setTemplates);
    return () => {
      alive = false;
      subscribers.delete(setTemplates);
    };
  }, []);
  return templates;
}
