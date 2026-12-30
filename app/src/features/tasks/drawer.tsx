import { useEffect, useRef, useState } from "react";
import { Animated, Image, Modal, PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useApp } from "@/src/app-context";
import { useTheme } from "@/src/theme";
import type { TaskList } from "@/src/types";
import { Ionicons, isImageUri, SMART_LISTS, type Selection, type SmartKey } from "./shared";
import { useStyles } from "./styles";

export const ITEM_HEIGHT = 52;

export function DraggableListSection({
  lists,
  activeListId,
  listCounts,
  onSelectList,
  onDeleteList,
  onReorder,
  onDragStart,
  onDragEnd,
  styles,
  colors,
}: {
  lists: TaskList[];
  activeListId: string | null;
  listCounts: Record<string, number>;
  onSelectList: (id: string) => void;
  onDeleteList?: (id: string, name: string) => void;
  onReorder: (ids: string[]) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const [items, setItems] = useState(lists);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const dragY = useRef(new Animated.Value(0)).current;

  // Animated offset values for each slot
  const animOffsets = useRef<Animated.Value[]>([]).current;
  if (animOffsets.length !== lists.length) {
    animOffsets.length = 0;
    lists.forEach(() => animOffsets.push(new Animated.Value(0)));
  }

  const draggingIndexRef = useRef<number | null>(null);
  const hoverIndexRef = useRef<number | null>(null);
  const itemsRef = useRef(lists);
  itemsRef.current = items;

  useEffect(() => {
    setItems(lists);
  }, [lists]);

  const updateNeighborOffsets = (dragIdx: number, hoverIdx: number) => {
    itemsRef.current.forEach((_, idx) => {
      if (idx === dragIdx) return;
      let targetY = 0;
      if (hoverIdx > dragIdx) {
        if (idx > dragIdx && idx <= hoverIdx) {
          targetY = -ITEM_HEIGHT;
        }
      } else if (hoverIdx < dragIdx) {
        if (idx < dragIdx && idx >= hoverIdx) {
          targetY = ITEM_HEIGHT;
        }
      }
      if (animOffsets[idx]) {
        Animated.spring(animOffsets[idx], {
          toValue: targetY,
          friction: 9,
          tension: 90,
          useNativeDriver: true,
        }).start();
      }
    });
  };

  const resetAllOffsets = () => {
    animOffsets.forEach((anim) => {
      anim.setValue(0);
    });
  };

  const getPanResponder = (index: number) =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderGrant: () => {
        draggingIndexRef.current = index;
        hoverIndexRef.current = index;
        setDraggingIndex(index);
        dragY.setValue(0);
        resetAllOffsets();
        onDragStart();
      },
      onPanResponderMove: (_, gestureState) => {
        dragY.setValue(gestureState.dy);
        const curItems = itemsRef.current;
        const startIndex = draggingIndexRef.current ?? index;
        const dy = gestureState.dy;

        let delta = 0;
        if (dy > 0) {
          delta = Math.floor((dy + ITEM_HEIGHT * 0.35) / ITEM_HEIGHT);
        } else {
          delta = Math.ceil((dy - ITEM_HEIGHT * 0.35) / ITEM_HEIGHT);
        }

        const nextHover = Math.max(0, Math.min(curItems.length - 1, startIndex + delta));

        if (nextHover !== hoverIndexRef.current) {
          hoverIndexRef.current = nextHover;
          updateNeighborOffsets(startIndex, nextHover);
        }
      },
      onPanResponderRelease: () => {
        const startIndex = draggingIndexRef.current;
        const targetIndex = hoverIndexRef.current;
        const curItems = [...itemsRef.current];

        if (startIndex !== null && targetIndex !== null && startIndex !== targetIndex) {
          const [movedItem] = curItems.splice(startIndex, 1);
          curItems.splice(targetIndex, 0, movedItem);
          setItems(curItems);
          onReorder(curItems.map((item) => item.id));
        }

        draggingIndexRef.current = null;
        hoverIndexRef.current = null;
        setDraggingIndex(null);
        dragY.setValue(0);
        resetAllOffsets();
        onDragEnd();
      },
      onPanResponderTerminate: () => {
        draggingIndexRef.current = null;
        hoverIndexRef.current = null;
        setDraggingIndex(null);
        dragY.setValue(0);
        resetAllOffsets();
        onDragEnd();
      },
    });

  return (
    <View style={{ marginVertical: 2 }}>
      {items.map((list, index) => {
        const isDragging = draggingIndex === index;
        const panResponder = getPanResponder(index);
        const animOffset = animOffsets[index] || new Animated.Value(0);

        return (
          <Animated.View
            key={list.id}
            style={[
              styles.drawerRow,
              activeListId === list.id && styles.drawerRowActive,
              isDragging
                ? {
                    transform: [{ translateY: dragY }],
                    zIndex: 99,
                    backgroundColor: colors.surfaceSecondary,
                    shadowColor: "#000",
                    shadowOpacity: 0.2,
                    shadowRadius: 10,
                    shadowOffset: { width: 0, height: 4 },
                    elevation: 8,
                  }
                : {
                    transform: [{ translateY: animOffset }],
                  },
            ]}
          >
            <Pressable
              testID={`user-list-${list.id}`}
              onPress={() => onSelectList(list.id)}
              style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12 }}
            >
              <View style={styles.drawerIconEmoji}>
                <Text style={{ fontSize: 20 }}>{list.emoji}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.drawerLabel, activeListId === list.id && styles.drawerLabelActive]}>
                  {list.name}
                </Text>
                {list.system ? <Text style={styles.drawerHint}>System list</Text> : null}
              </View>
              <Text style={styles.drawerCount}>{listCounts[list.id] ?? 0}</Text>
            </Pressable>

            {!list.system && onDeleteList ? (
              <Pressable
                testID={`delete-list-${list.id}`}
                onPress={() => onDeleteList(list.id, list.name)}
                style={{ paddingHorizontal: 6, paddingVertical: 4 }}
              >
                <Ionicons name="trash-outline" size={18} color={colors.error} />
              </Pressable>
            ) : null}

            <View
              {...panResponder.panHandlers}
              style={[styles.dragHandle, { touchAction: "none", userSelect: "none" } as any]}
              testID={`drag-handle-${list.id}`}
            >
              <Ionicons name="reorder-three-outline" size={24} color={isDragging ? colors.brandPrimary : colors.muted} />
            </View>
          </Animated.View>
        );
      })}
    </View>
  );
}

export const formatClockTime = (iso?: string | null) => {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true });
  } catch {
    return "";
  }
};

export function DrawerSheet(props: {
  visible: boolean;
  selection: Selection;
  lists: TaskList[];
  listCounts: Record<string, number>;
  smartCounts: Record<SmartKey, number>;
  allDatesScope: "all" | "mine" | "other";
  assignedToMeCount: number;
  otherCount: number;
  userName: string;
  userEmail: string;
  onSelectSmart: (key: SmartKey) => void;
  onSelectAllDatesScope: (scope: "all" | "mine" | "other") => void;
  onSelectList: (id: string) => void;
  onDeleteList?: (id: string, name: string) => void;
  onNavigateInsights: () => void;
  onNavigateFollowing: () => void;
  followingActive: boolean;
  onClose: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const insets = useSafeAreaInsets();
  const { user, reorderLists, todayAttendance } = useApp();
  const [isDragging, setIsDragging] = useState(false);
  const [attendanceModal, setAttendanceModal] = useState(false);

  const {
    visible,
    selection,
    lists,
    listCounts,
    smartCounts,
    allDatesScope,
    assignedToMeCount,
    otherCount,
    userName,
    userEmail,
    onSelectSmart,
    onSelectAllDatesScope,
    onSelectList,
    onDeleteList,
    onNavigateInsights,
    onNavigateFollowing,
    followingActive,
    onClose,
    styles,
    colors,
  } = props;
  const activeListId = selection.kind === "list" ? selection.id : null;
  const activeSmart = selection.kind === "smart" && !followingActive ? selection.key : null;

  return (
    <Modal visible={visible} animationType="fade" transparent statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable onPress={onClose} style={styles.drawerBackdrop}>
        <Pressable
          onPress={() => { /* trap */ }}
          style={[
            styles.drawerPanel,
            {
              paddingTop: Math.max(insets.top + 12, 44),
              paddingBottom: Math.max(insets.bottom, 12),
            },
          ]}
          testID="drawer-panel"
        >
          <View style={styles.drawerHeader}>
            <View style={styles.drawerAvatar}>
              {isImageUri(user?.avatarUrl) ? (
                <Image source={{ uri: user!.avatarUrl }} style={{ width: 44, height: 44, borderRadius: 22 }} />
              ) : user?.avatarUrl ? (
                <Text style={{ fontSize: 22 }}>{user.avatarUrl}</Text>
              ) : (
                <Text style={styles.drawerAvatarText}>{(userName || "T").slice(0, 1).toUpperCase()}</Text>
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.drawerName}>{userName}</Text>
              <Text style={styles.drawerEmail} numberOfLines={1}>{userEmail}</Text>
            </View>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} scrollEnabled={!isDragging}>
            <Text style={[styles.drawerSection, { marginTop: 8 }]}>Smart lists</Text>
            {SMART_LISTS.map((list) => {
              if (list.key === "tomorrow") {
                return (
                  <Pressable
                    key="following"
                    testID="drawer-following"
                    onPress={onNavigateFollowing}
                    style={({ pressed }) => [
                      styles.drawerRow,
                      followingActive && styles.drawerRowActive,
                      pressed && styles.rowPressed,
                    ]}
                  >
                    <View style={[styles.drawerIcon, followingActive && styles.drawerIconActive]}>
                      <Ionicons
                        name="eye-outline"
                        size={18}
                        color={followingActive ? colors.onBrandPrimary : colors.brandPrimary}
                      />
                    </View>
                    <Text style={[styles.drawerLabel, { flex: 1 }, followingActive && styles.drawerLabelActive]}>
                      Informed & Escalations
                    </Text>
                  </Pressable>
                );
              }
              const isSmartActive = activeSmart === list.key;

              return (
                <Pressable
                  key={list.key}
                  testID={`smart-${list.key}`}
                  onPress={() => onSelectSmart(list.key)}
                  style={({ pressed }) => [
                    styles.drawerRow,
                    isSmartActive && styles.drawerRowActive,
                    pressed && styles.rowPressed,
                  ]}
                >
                  <View
                    style={[
                      styles.drawerIcon,
                      isSmartActive && styles.drawerIconActive,
                    ]}
                  >
                    <Ionicons
                      name={list.icon as never}
                      size={18}
                      color={
                        isSmartActive
                          ? colors.onBrandPrimary
                          : colors.brandPrimary
                      }
                    />
                  </View>
                  <Text
                    style={[
                      styles.drawerLabel,
                      { flex: 1 },
                      isSmartActive && styles.drawerLabelActive,
                    ]}
                  >
                    {list.label}
                  </Text>
                  <Text
                    style={[
                      styles.drawerCount,
                      isSmartActive && {
                        color: colors.brandPrimary,
                        fontWeight: "600",
                      },
                    ]}
                  >
                    {smartCounts[list.key]}
                  </Text>
                </Pressable>
              );
            })}

            {/* <View style={styles.drawerSectionHeader}>
              <Text style={styles.drawerSection}>Lists</Text>
            </View> */}

            {/* <DraggableListSection
              lists={lists}
              activeListId={activeListId}
              listCounts={listCounts}
              onSelectList={(id) => onSelectList(id)}
              onDeleteList={onDeleteList}
              onReorder={(newIds) => void reorderLists(newIds)}
              onDragStart={() => setIsDragging(true)}
              onDragEnd={() => setIsDragging(false)}
              styles={styles}
              colors={colors}
            /> */}

            <View style={styles.drawerSectionHeader}>
              <Text style={styles.drawerSection}>Tools</Text>
            </View>
            {/* Attendance & Clock drawer item — disabled for now
            <Pressable
              testID="drawer-attendance"
              onPress={() => setAttendanceModal(true)}
              style={({ pressed }) => [styles.drawerRow, pressed && styles.rowPressed]}
            >
              <View
                style={[
                  styles.drawerIcon,
                  todayAttendance?.checkOut
                    ? { backgroundColor: "rgba(16, 185, 129, 0.12)" }
                    : todayAttendance?.checkIn
                    ? { backgroundColor: "rgba(59, 130, 246, 0.12)" }
                    : null,
                ]}
              >
                <Ionicons
                  name={todayAttendance?.checkOut ? "checkmark-circle-outline" : todayAttendance?.checkIn ? "time" : "time-outline"}
                  size={18}
                  color={todayAttendance?.checkOut ? "#10B981" : todayAttendance?.checkIn ? "#3B82F6" : colors.brandPrimary}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.drawerLabel}>Attendance & Clock</Text>
                <Text style={styles.drawerHint}>
                  {todayAttendance?.checkOut
                    ? `Clocked out · ${formatClockTime(todayAttendance.checkOut)}`
                    : todayAttendance?.checkIn
                    ? `Clocked in · ${formatClockTime(todayAttendance.checkIn)}`
                    : "Tap to clock in for today"}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.muted} />
            </Pressable>
            */}
            <Pressable testID="drawer-insights" onPress={onNavigateInsights} style={({ pressed }) => [styles.drawerRow, pressed && styles.rowPressed]}>
              <View style={styles.drawerIcon}><Ionicons name="bar-chart-outline" size={18} color={colors.brandPrimary} /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.drawerLabel}>Your week</Text>
                <Text style={styles.drawerHint}>Completed, on-time rate, overdue</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.muted} />
            </Pressable>
          </ScrollView>
        </Pressable>
      </Pressable>

      {/* Attendance modal — disabled for now
      {attendanceModal && (
        <Modal
          visible={attendanceModal}
          animationType="fade"
          transparent
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={() => setAttendanceModal(false)}
        >
          <Pressable onPress={() => setAttendanceModal(false)} style={styles.modalBackdrop}>
            <Pressable onPress={() => {}} style={{ width: "100%", maxWidth: 360 }}>
              <ClockWidget variant="card" onClose={() => setAttendanceModal(false)} />
            </Pressable>
          </Pressable>
        </Modal>
      )}
      */}
    </Modal>
  );
}

export function MenuSheet(props: {
  visible: boolean;
  onSignOut: () => void;
  onClose: () => void;
  onOpenVoice: () => void;
  onOpenFilter: () => void;
  onOpenViewOptions: () => void;
  onOpenArrange: () => void;
  onShareList: () => void;
  styles: ReturnType<typeof useStyles>;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  const insets = useSafeAreaInsets();
  const { visible, onSignOut, onClose, onOpenVoice, onOpenFilter, onOpenViewOptions, onOpenArrange, onShareList, styles, colors } = props;
  return (
    <Modal visible={visible} animationType="fade" transparent statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable onPress={onClose} style={styles.menuBackdrop}>
        <Pressable onPress={() => { /* trap */ }} style={[styles.menuCard, { top: insets.top + 44 }]} testID="menu-card">
          <MenuItem icon="mic-outline" label="Voice capture" onPress={onOpenVoice} styles={styles} colors={colors} testID="menu-voice" />
          <MenuItem icon="funnel-outline" label="Filter" onPress={onOpenFilter} styles={styles} colors={colors} testID="menu-filter" />
          <MenuItem icon="options-outline" label="View options" onPress={onOpenViewOptions} styles={styles} colors={colors} testID="menu-view" />
          <MenuItem icon="swap-vertical-outline" label="Arrange tasks" onPress={onOpenArrange} styles={styles} colors={colors} testID="menu-arrange" />
          <MenuItem icon="share-social-outline" label="Share list" onPress={onShareList} styles={styles} colors={colors} testID="menu-share" />
          <View style={styles.menuDivider} />
          <MenuItem icon="log-out-outline" label="Sign out" onPress={onSignOut} tone="danger" styles={styles} colors={colors} testID="menu-sign-out" />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function MenuItem({ icon, label, onPress, tone = "default", styles, colors, testID }: { icon: string; label: string; onPress: () => void; tone?: "default" | "danger"; styles: ReturnType<typeof useStyles>; colors: ReturnType<typeof useTheme>["colors"]; testID: string }) {
  const color = tone === "danger" ? colors.error : colors.onSurface;
  return (
    <Pressable testID={testID} onPress={onPress} style={({ pressed }) => [styles.menuItem, pressed && styles.rowPressed]}>
      <Ionicons name={icon as never} size={18} color={color} />
      <Text style={[styles.menuLabel, { color }]}>{label}</Text>
    </Pressable>
  );
}

