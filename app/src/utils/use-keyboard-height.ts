import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * How much of the bottom of the screen the keyboard covers (0 when hidden).
 *
 * Bottom sheets inside a <Modal> don't get resized for the keyboard on Android
 * (edge-to-edge ignores adjustResize), so they lift themselves by this amount.
 *
 * Android reports the keyboard height without the navigation bar underneath it, so that
 * inset is added back; otherwise sheets end up partly behind the keyboard.
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    // iOS has "will" events, so the sheet moves with the keyboard; Android only has "did".
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvent, (e) => setHeight(e.endCoordinates.height));
    const hide = Keyboard.addListener(hideEvent, () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return height > 0 && Platform.OS === "android" ? height + insets.bottom : height;
}
