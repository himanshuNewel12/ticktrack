import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { format, formatDistanceToNowStrict } from "date-fns";

import { useTheme } from "../theme";
import { useApp } from "../app-context";
import type { AppNotification, Task } from "../types";
import { storage } from "../utils/storage";

/** Scroll offset after which the "Latest" shortcut back to the top appears. */
const SHOW_LATEST_AFTER = 300;

type Props = {
  visible: boolean;
  onClose: () => void;
  onSelectTask?: (task: Task) => void;
};

export function NotificationsModal({ visible, onClose, onSelectTask }: Props) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { user, notifications, unreadNotificationCount, markNotificationRead, markAllNotificationsRead, tasks, refresh } = useApp();

  const [refreshing, setRefreshing] = useState(false);
  const [showLatest, setShowLatest] = useState(false);

  // Resume where the user left off: on open, scroll to the notification right after the one
  // they last tapped, so they don't have to scroll past everything they already read.
  const lastOpenedKey = user?.id ? `ticktrack_notif_last_opened_${user.id}` : null;
  const lastOpenedIdRef = useRef<string | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const cardY = useRef<Record<string, number>>({});
  const pendingScrollId = useRef<string | null>(null);
  // Scroll offset to restore when the list reopens after visiting a task's details.
  const scrollY = useRef(0);
  const resumeOffset = useRef<number | null>(null);

  const applyResumeOffset = () => {
    const y = resumeOffset.current;
    if (y === null) return;
    resumeOffset.current = null;
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y, animated: false }));
  };

  useEffect(() => {
    lastOpenedIdRef.current = null;
    if (!lastOpenedKey) return;
    void storage.getItem(lastOpenedKey, null as string | null).then((id) => {
      if (typeof id === "string") lastOpenedIdRef.current = id;
    });
  }, [lastOpenedKey]);

  const scrollToPending = () => {
    const id = pendingScrollId.current;
    if (!id || cardY.current[id] === undefined) return;
    pendingScrollId.current = null;
    // Leave a sliver of the read card above so it's clear where the user is.
    const y = Math.max(0, cardY.current[id] - 24);
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y, animated: false }));
  };

  useEffect(() => {
    if (!visible) {
      cardY.current = {};
      pendingScrollId.current = null;
      return;
    }
    // Back from a task's details: return to exactly where the user was.
    if (resumeOffset.current !== null) {
      pendingScrollId.current = null;
      return;
    }
    const idx = notifications.findIndex((n) => n.id === lastOpenedIdRef.current);
    // Only once per open; later list refreshes must not yank the scroll position.
    pendingScrollId.current = idx < 0 ? null : (notifications[idx + 1] ?? notifications[idx]).id;
    scrollToPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const rememberOpened = (id: string) => {
    lastOpenedIdRef.current = id;
    if (lastOpenedKey) void storage.setItem(lastOpenedKey, id);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  };

  /** Closed by the user (X, backdrop, back button). */
  const close = () => {
    resumeOffset.current = null;
    setShowLatest(false);
    onClose();
  };

  const handleNotificationPress = (item: AppNotification) => {
    rememberOpened(item.id);
    if (!item.isRead) {
      void markNotificationRead(item.id);
    }

    const entityId = item.metadata?.entityId;
    if (entityId && onSelectTask) {
      const matched = tasks.find((t) => t.id === entityId);
      if (matched) {
        // Hide (not close) — the parent reopens the list when the task details close.
        resumeOffset.current = scrollY.current;
        setShowLatest(false);
        onSelectTask(matched);
      }
    }
  };

  const formatTimestamp = (isoStr: string) => {
    try {
      const d = new Date(isoStr);
      if (isNaN(d.getTime())) return isoStr;
      // Compact ("2d", "5m") so it fits on the title row.
      const s = formatDistanceToNowStrict(d);
      const [n, unit] = s.split(" ");
      return unit?.startsWith("second") ? "now" : `${n}${unit?.startsWith("month") ? "mo" : unit?.[0] ?? ""}`;
    } catch {
      return isoStr;
    }
  };

  // Older notifications were saved as "Headline: Name" plus a date/time line; show
  // just the activity name and the message.
  const cleanTitle = (item: AppNotification) =>
    item.metadata?.entityType?.startsWith("ACTIVITY")
      ? item.title.replace(
          /^(New (recurring )?activity assigned|New remark added|Recurring activity cancelled|Activity (postponed|rescheduled|completed|cancelled|series cancelled|marked as \w+)|Series cancelled):\s*/i,
          ""
        )
      : item.title;

  // "Himanshu Singh cancelled this activity." -> "HS - cancelled the activity".
  // When remarks exist they replace the action: "...\nRemarks: xyz" -> "HS - xyz".
  const ACTION_PATTERNS: [RegExp, (m: RegExpMatchArray) => string][] = [
    [/^(.+?) assigned you a repeating activity\.?/i, () => "assigned you a repeating activity"],
    [/^(.+?) assigned you an activity\.?/i, () => "assigned you an activity"],
    [/^(.+?) moved an activity to a new time\.?/i, () => "postponed the activity"],
    [/^(.+?) marked this activity as completed\.?/i, () => "marked it completed"],
    [/^(.+?) cancelled a repeating activity\.?/i, () => "cancelled the repeating activity"],
    [/^(.+?) cancelled this activity\.?/i, () => "cancelled the activity"],
    [/^(.+?) updated activity status to (\w+)\.?/i, (m) => `marked it ${m[2].toLowerCase()}`],
    [/^(.+?) added a remark on this activity\.?/i, () => ""],
  ];

  const initialsOf = (name: string) =>
    name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";

  const cleanBody = (item: AppNotification) => {
    if (!item.body || !item.metadata?.entityType?.startsWith("ACTIVITY")) return item.body;
    const lines = item.body
      .split("\n")
      .filter((line) => !/^\d{2} [A-Za-z]{3} \d{4}/.test(line.trim()));
    const first = (lines[0] ?? "").trim();
    const rest = lines.slice(1).join("\n").trim();
    const remarksAt = rest.search(/Remarks:/i);
    const descAt = rest.search(/Description:/i);

    let remarks = "";
    if (remarksAt >= 0) {
      const fromRemarks = rest.slice(remarksAt).replace(/^Remarks:\s*/i, "");
      const nextIdx = fromRemarks.search(/\n(Description|Remarks):/i);
      remarks = (nextIdx >= 0 ? fromRemarks.slice(0, nextIdx) : fromRemarks).trim();
    }

    let description = "";
    if (descAt >= 0) {
      const fromDesc = rest.slice(descAt).replace(/^Description:\s*/i, "");
      const nextIdx = fromDesc.search(/\n(Description|Remarks):/i);
      description = (nextIdx >= 0 ? fromDesc.slice(0, nextIdx) : fromDesc).trim();
    }

    for (const [re, toAction] of ACTION_PATTERNS) {
      const m = first.match(re);
      if (!m) continue;
      const initials = initialsOf(m[1]);
      const action = toAction(m);

      // Show the content directly: "SV - <remark>" or "SV - <description>".
      if (remarks) return `${initials} - ${remarks}`;
      if (description) return `${initials} - ${description}`;

      // Postponed: lead with the revised date (taken from the task's current window).
      if (/postponed/.test(action)) {
        const t = tasks.find((x) => x.id === item.metadata?.entityId);
        const raw = t?.endAt || t?.startAt || t?.due_date;
        const d = raw ? new Date(raw) : null;
        const when = d && !isNaN(d.getTime()) ? format(d, "d MMM") : "";
        return when ? `${initials} - postponed to ${when}` : `${initials} - postponed the activity`;
      }

      if (!action) {
        // "added a remark on this activity"
        return `${initials} added a remark`;
      }

      return `${initials} - ${action}`;
    }
    return lines.join("\n").trim();
  };

  const getNotificationIcon = (type: string) => {
    const t = (type || "").toUpperCase();
    if (t.includes("ASSIGNED") || t.includes("ASSIGN")) {
      return { name: "person-add" as const, color: colors.brandPrimary };
    }
    if (t.includes("COMPLETED") || t.includes("COMPLETE")) {
      return { name: "checkmark-circle" as const, color: colors.success };
    }
    if (t.includes("POSTPONED") || t.includes("RESCHEDULE")) {
      return { name: "time" as const, color: colors.warning };
    }
    if (t.includes("CANCEL")) {
      return { name: "close-circle" as const, color: colors.error };
    }
    return { name: "notifications" as const, color: colors.info };
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <Pressable onPress={close} style={styles.backdrop}>
        <Pressable
          onPress={() => { /* trap */ }}
          style={[styles.sheet, { paddingBottom: insets.bottom + 16 }]}
          testID="notifications-modal"
        >
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="notifications" size={22} color={colors.brandPrimary} />
              <Text style={styles.headerTitle}>Notifications</Text>
              {unreadNotificationCount > 0 ? (
                <View style={styles.unreadBadge}>
                  <Text style={styles.unreadBadgeText}>{unreadNotificationCount}</Text>
                </View>
              ) : null}
            </View>

            <View style={styles.headerActions}>
              {unreadNotificationCount > 0 ? (
                <Pressable
                  onPress={() => void markAllNotificationsRead()}
                  style={styles.markAllBtn}
                  testID="mark-all-read-btn"
                >
                  <Ionicons name="checkmark-done" size={16} color={colors.brandPrimary} />
                  <Text style={styles.markAllText}>Mark all read</Text>
                </Pressable>
              ) : null}
              <Pressable onPress={close} style={styles.closeBtn} testID="close-notifications-btn">
                <Ionicons name="close" size={22} color={colors.onSurface} />
              </Pressable>
            </View>
          </View>

          {/* List of Notifications */}
          <ScrollView
            ref={scrollRef}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.listContent}
            onContentSizeChange={() => {
              applyResumeOffset();
              scrollToPending();
            }}
            scrollEventThrottle={100}
            onScroll={(e) => {
              scrollY.current = e.nativeEvent.contentOffset.y;
              const away = e.nativeEvent.contentOffset.y > SHOW_LATEST_AFTER;
              if (away !== showLatest) setShowLatest(away);
            }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                tintColor={colors.brandPrimary}
                colors={[colors.brandPrimary]}
              />
            }
          >
            {notifications.length === 0 ? (
              <View style={styles.emptyContainer}>
                <View style={styles.emptyIconCircle}>
                  <Ionicons name="notifications-off-outline" size={38} color={colors.muted} />
                </View>
                <Text style={styles.emptyTitle}>No Notifications</Text>
                <Text style={styles.emptySubtitle}>
                  You're all caught up! New task assignments and action alerts will appear here.
                </Text>
              </View>
            ) : (
              notifications.map((item) => {
                const iconInfo = getNotificationIcon(item.type);
                const hasMatchingTask = Boolean(item.metadata?.entityId && tasks.some((t) => t.id === item.metadata?.entityId));

                return (
                  <Pressable
                    key={item.id}
                    onLayout={(e) => {
                      cardY.current[item.id] = e.nativeEvent.layout.y;
                      if (pendingScrollId.current === item.id) scrollToPending();
                    }}
                    onPress={() => handleNotificationPress(item)}
                    style={({ pressed }) => [
                      styles.notificationCard,
                      !item.isRead && styles.notificationCardUnread,
                      pressed && { opacity: 0.75 },
                    ]}
                    testID={`notification-card-${item.id}`}
                  >
                    <View style={[styles.iconCircle, { backgroundColor: iconInfo.color + "18" }]}>
                      <Ionicons name={iconInfo.name} size={20} color={iconInfo.color} />
                    </View>

                    <View style={styles.cardContent}>
                      <View style={styles.cardHeaderRow}>
                        <Text style={[styles.cardTitle, !item.isRead && styles.cardTitleUnread]} numberOfLines={1} ellipsizeMode="tail">
                          {cleanTitle(item)}
                        </Text>
                        <Text style={styles.cardTime}>{formatTimestamp(item.createdAt)}</Text>
                        {!item.isRead ? <View style={styles.unreadDot} /> : null}
                        {hasMatchingTask ? (
                          <Ionicons name="chevron-forward" size={14} color={colors.brandPrimary} />
                        ) : null}
                      </View>

                      {cleanBody(item) ? (
                        <Text style={styles.cardBody}>
                          {cleanBody(item)}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })
            )}
          </ScrollView>

          {/* Shortcut back to the newest notifications after resuming further down the list. */}
          {showLatest ? (
            <Pressable
              testID="notifications-jump-latest"
              onPress={() => scrollRef.current?.scrollTo({ y: 0, animated: true })}
              style={({ pressed }) => [styles.latestPill, { bottom: insets.bottom + 24 }, pressed && { opacity: 0.85 }]}
            >
              <Ionicons name="arrow-up" size={14} color="#FFFFFF" />
              <Text style={styles.latestPillText}>Latest</Text>
            </Pressable>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function useStyles() {
  const { colors } = useTheme();

  return StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: "rgba(0, 0, 0, 0.45)",
      justifyContent: "flex-end",
    },
    sheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      maxHeight: "85%",
      minHeight: "45%",
      paddingTop: 16,
      paddingHorizontal: 18,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingBottom: 14,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    headerTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    },
    headerTitle: {
      fontSize: 18,
      fontWeight: "700",
      color: colors.onSurface,
    },
    unreadBadge: {
      backgroundColor: colors.brandPrimary,
      borderRadius: 12,
      paddingHorizontal: 7,
      paddingVertical: 2,
    },
    unreadBadgeText: {
      color: "#FFFFFF",
      fontSize: 11,
      fontWeight: "700",
    },
    headerActions: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
    },
    markAllBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingVertical: 5,
      paddingHorizontal: 8,
      borderRadius: 12,
      backgroundColor: colors.surfaceSecondary,
    },
    markAllText: {
      fontSize: 12,
      fontWeight: "600",
      color: colors.brandPrimary,
    },
    closeBtn: {
      padding: 6,
      borderRadius: 20,
    },
    listContent: {
      paddingVertical: 10,
      gap: 6,
    },
    latestPill: {
      position: "absolute",
      alignSelf: "center",
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: 18,
      backgroundColor: colors.brandPrimary,
      shadowColor: "#000",
      shadowOpacity: 0.15,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
      elevation: 4,
    },
    latestPillText: {
      color: "#FFFFFF",
      fontSize: 12,
      fontWeight: "600",
    },
    notificationCard: {
      flexDirection: "row",
      backgroundColor: colors.surfaceSecondary,
      borderRadius: 12,
      paddingVertical: 8,
      paddingHorizontal: 10,
      gap: 10,
      alignItems: "center",
    },
    notificationCardUnread: {
      backgroundColor: colors.brandPrimary + "10",
      borderWidth: 1,
      borderColor: colors.brandPrimary + "30",
    },
    iconCircle: {
      width: 32,
      height: 32,
      borderRadius: 16,
      alignItems: "center",
      justifyContent: "center",
    },
    cardContent: {
      flex: 1,
      gap: 1,
    },
    cardHeaderRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 6,
    },
    cardTitle: {
      flex: 1,
      fontSize: 14,
      fontWeight: "600",
      color: colors.onSurface,
      lineHeight: 19,
    },
    cardTitleUnread: {
      fontWeight: "700",
      color: colors.onSurface,
    },
    unreadDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.brandPrimary,
    },
    cardBody: {
      fontSize: 13,
      color: colors.muted,
      lineHeight: 18,
    },
    cardFooterRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: 4,
    },
    cardTime: {
      fontSize: 11,
      color: colors.muted,
    },
    viewTaskHint: {
      flexDirection: "row",
      alignItems: "center",
      gap: 2,
    },
    viewTaskHintText: {
      fontSize: 11,
      fontWeight: "600",
      color: colors.brandPrimary,
    },
    emptyContainer: {
      paddingVertical: 48,
      alignItems: "center",
      paddingHorizontal: 24,
      gap: 10,
    },
    emptyIconCircle: {
      width: 68,
      height: 68,
      borderRadius: 34,
      backgroundColor: colors.surfaceSecondary,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: 6,
    },
    emptyTitle: {
      fontSize: 17,
      fontWeight: "700",
      color: colors.onSurface,
    },
    emptySubtitle: {
      fontSize: 13,
      color: colors.muted,
      textAlign: "center",
      lineHeight: 19,
    },
  });
}
