import { expect, test } from "bun:test";
import { mockIPC } from "@tauri-apps/api/mocks";

import {
  deleteCallVoiceProfile,
  enrollCallVoiceProfile,
  getCallVoiceProfile,
} from "./callVoiceProfile";

test("voice profile IPC uses the stable command contract", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  const calls: Array<{ command: string; args: unknown }> = [];
  mockIPC((command, args) => {
    calls.push({ command, args });
    if (command === "get_call_voice_profile") {
      return {
        enrolled: false,
        available: true,
        sampleCount: 0,
        modelId: null,
        updatedAt: null,
        message: null,
      };
    }
    if (command === "enroll_call_voice_profile") {
      return {
        enrolled: true,
        available: true,
        sampleCount: 1,
        modelId: "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced",
        updatedAt: "2026-12-09T12:00:00Z",
        message: null,
      };
    }
    if (command === "delete_call_voice_profile") {
      return {
        enrolled: false,
        available: true,
        sampleCount: 0,
        modelId: null,
        updatedAt: null,
        message: null,
      };
    }
    throw new Error(`unexpected command ${command}`);
  });

  try {
    const initial = await getCallVoiceProfile();
    expect(initial.enrolled).toBe(false);

    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
    const enrolled = await enrollCallVoiceProfile({
      blob,
      localModelsDir: " /tmp/models ",
    });
    expect(enrolled.enrolled).toBe(true);
    expect(enrolled.sampleCount).toBe(1);

    const enrollCall = calls.find((call) => call.command === "enroll_call_voice_profile");
    expect(enrollCall?.args).toEqual({
      audioBase64: "AQID",
      mimeType: "audio/webm",
      localModelsDir: "/tmp/models",
    });

    const deleted = await deleteCallVoiceProfile();
    expect(deleted.enrolled).toBe(false);
    expect(calls.some((call) => call.command === "delete_call_voice_profile")).toBe(true);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
