import { router, Tabs } from "expo-router";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useApp } from "@/src/app-context";
import { OfflineBanner } from "@/src/components/offline-banner";
import { FloatingTabBar } from "@/src/components/floating-tab-bar";

export default function TabLayout() {
  const { token, loading } = useApp();

  useEffect(() => {
    if (!loading && !token) {
      router.replace("/");
    }
  }, [loading, token]);

  return (
    <View style={styles.root}>
      <OfflineBanner />
      <Tabs
        tabBar={(props) => <FloatingTabBar {...props} />}
        screenOptions={{ headerShown: false }}
      >
        <Tabs.Screen name="tasks" options={{ title: "Tasks" }} />
        <Tabs.Screen name="calendar" options={{ title: "Calendar" }} />
        <Tabs.Screen name="search" options={{ title: "Search" }} />
        <Tabs.Screen name="settings" options={{ title: "Settings" }} />
        <Tabs.Screen name="today" options={{ href: null }} />
        <Tabs.Screen name="focus" options={{ href: null }} />
        <Tabs.Screen name="habits" options={{ href: null }} />
      </Tabs>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
