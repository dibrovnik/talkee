/**
 * Synchronous platform detection for the Talkee webviews.
 *
 * The widget/store defaults are module constants evaluated at import time, so
 * detection must not depend on an async Tauri OS call. WebView2 reports
 * `navigator.userAgentData.platform === "Windows"`; Safari/WKWebView expose
 * `navigator.platform` (`MacIntel`, `Win32`, ...). An explicit navigator-like
 * object can be injected for deterministic tests.
 */
export type TalkeePlatform = "macos" | "windows" | "other";

export interface NavigatorLike {
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string } | null;
}

function globalNavigator(): NavigatorLike | undefined {
  const nav = (globalThis as { navigator?: NavigatorLike }).navigator;
  return nav && typeof nav === "object" ? nav : undefined;
}

export function resolvePlatform(nav?: NavigatorLike): TalkeePlatform {
  const source = nav ?? globalNavigator();
  if (!source) {
    return "other";
  }
  const declared = (source.userAgentData?.platform ?? "").toLowerCase();
  if (declared.includes("win")) {
    return "windows";
  }
  if (declared.includes("mac")) {
    return "macos";
  }
  const platform = (source.platform ?? "").toLowerCase();
  if (platform.startsWith("win")) {
    return "windows";
  }
  if (platform.includes("mac")) {
    return "macos";
  }
  const userAgent = (source.userAgent ?? "").toLowerCase();
  if (userAgent.includes("windows")) {
    return "windows";
  }
  if (userAgent.includes("macintosh") || userAgent.includes("mac os x")) {
    return "macos";
  }
  return "other";
}

export function currentPlatform(nav?: NavigatorLike): TalkeePlatform {
  return resolvePlatform(nav);
}

export function isWindows(nav?: NavigatorLike): boolean {
  return resolvePlatform(nav) === "windows";
}

export function isMacOS(nav?: NavigatorLike): boolean {
  return resolvePlatform(nav) === "macos";
}
