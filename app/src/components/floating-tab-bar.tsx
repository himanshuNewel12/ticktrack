import { Ionicons as BaseIonicons } from "@expo/vector-icons";
import type { Tabs } from "expo-router";
import * as Haptics from "expo-haptics";
import { type ComponentProps, type ComponentType, useState } from "react";
import { ColorValue, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { makeStyles, useTheme } from "@/src/theme";
import { TaskComposer, type ComposerKind } from "@/src/components/task-composer";
import { triggerTabAddAction } from "@/src/components/tab-add-action";

type BottomTabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>["tabBar"]>>[0];

type LooseIconProps = { name: string; size: number; color?: ColorValue };
const Ionicons = BaseIonicons as unknown as ComponentType<LooseIconProps>;

/** Background of each tab screen, so the strip behind the floating bar blends in. */
const SCREEN_BACKGROUND: Record<string, "surface" | "surfaceSecondary"> = {
  tasks: "surfaceSecondary",
  calendar: "surface",
  search: "surface",
  settings: "surfaceSecondary",
};

/** Tabs shown in the bar, in order. Other routes (today, focus, habits) stay hidden. */
const TABS: { name: string; label: string; icon: string; activeIcon: string }[] = [
  { name: "tasks", label: "Tasks", icon: "checkbox-outline", activeIcon: "checkbox" },
  { name: "calendar", label: "Calendar", icon: "calendar-clear-outline", activeIcon: "calendar-clear" },
  { name: "search", label: "Search", icon: "search-outline", activeIcon: "search" },
  { name: "settings", label: "Settings", icon: "settings-outline", activeIcon: "settings" },
];

/**
 * Floating bottom navigation: a dark pill holding the tabs (the active one shown as a
 * light pill with icon and label) and a round "+" button beside it.
 */
export function FloatingTabBar({ state, navigation }: BottomTabBarProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [composer, setComposer] = useState<ComposerKind | null>(null);

  const activeName = state.routes[state.index]?.name;
  const stripColor = colors[SCREEN_BACKGROUND[activeName ?? ""] ?? "surfaceSecondary"];
  const inactiveColor = colors.muted;

  const tap = () => {
    if (Platform.OS !== "web") void Haptics.selectionAsync().catch(() => {});
  };

  const onAdd = () => {
    tap();
    if (!triggerTabAddAction()) setComposer("task");
  };

  return (
    <View style={[styles.container, { backgroundColor: stripColor, paddingBottom: insets.bottom + BOTTOM_GAP }]}>
      <View style={styles.row}>
        <View style={styles.bar}>
          {TABS.map((tab) => {
            const route = state.routes.find((r) => r.name === tab.name);
            if (!route) return null;
            const focused = activeName === tab.name;

            const onPress = () => {
              const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
              if (!focused && !event.defaultPrevented) {
                tap();
                navigation.navigate(route.name, route.params);
              }
            };

            return (
              <Pressable
                key={tab.name}
                testID={`tab-${tab.name}`}
                accessibilityRole="tab"
                accessibilityState={{ selected: focused }}
                accessibilityLabel={tab.label}
                onPress={onPress}
                onLongPress={() => navigation.emit({ type: "tabLongPress", target: route.key })}
                style={({ pressed }) => [styles.tab, focused && styles.tabActive, pressed && !focused && styles.pressed]}
              >
                <Ionicons
                  name={focused ? tab.activeIcon : tab.icon}
                  size={17}
                  color={focused ? colors.brandPrimary : inactiveColor}
                />
                <Text
                  numberOfLines={1}
                  style={[styles.label, focused ? styles.labelActive : { color: inactiveColor }]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Pressable
          testID="tab-add"
          accessibilityRole="button"
          accessibilityLabel="Add"
          onPress={onAdd}
          style={({ pressed }) => [styles.add, pressed && styles.addPressed]}
        >
          <Ionicons name="add" size={26} color={colors.onBrandPrimary} />
        </Pressable>
      </View>

      <TaskComposer kind={composer} onClose={() => setComposer(null)} />
    </View>
  );
}

const BAR_HEIGHT = 52;
/** Space between the bar and the bottom edge (added on top of the safe-area inset). */
const BOTTOM_GAP = 14;

const useStyles = makeStyles((colors) => ({
  container: {
    paddingHorizontal: 20,
    paddingTop: 6,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  bar: {
    flex: 1,
    height: BAR_HEIGHT,
    borderRadius: BAR_HEIGHT / 2,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 5,
    shadowColor: "#0F172A",
    shadowOpacity: 0.08,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  tab: {
    flex: 1,
    height: BAR_HEIGHT - 10,
    borderRadius: (BAR_HEIGHT - 10) / 2,
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
  // Accent at ~12% strength: a soft tint that follows the chosen accent in both themes.
  tabActive: { backgroundColor: `${colors.brandPrimary}1F` },
  pressed: { opacity: 0.7 },
  label: { fontSize: 10, fontWeight: "600" },
  labelActive: { color: colors.brandPrimary, fontWeight: "700" },
  add: {
    width: BAR_HEIGHT,
    height: BAR_HEIGHT,
    borderRadius: BAR_HEIGHT / 2,
    backgroundColor: colors.brandPrimary,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: colors.brandPrimary,
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  addPressed: { opacity: 0.88, transform: [{ scale: 0.95 }] },
}));
