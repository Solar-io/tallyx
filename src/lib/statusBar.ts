import { StatusBar, Style } from '@capacitor/status-bar';
import { Capacitor } from '@capacitor/core';

export async function setStatusBarStyle(isDark: boolean) {
  if (!Capacitor.isNativePlatform()) return;

  await StatusBar.setStyle({
    style: isDark ? Style.Dark : Style.Light,
  });
}

export async function hideStatusBar() {
  if (!Capacitor.isNativePlatform()) return;
  await StatusBar.hide();
}

export async function showStatusBar() {
  if (!Capacitor.isNativePlatform()) return;
  await StatusBar.show();
}
