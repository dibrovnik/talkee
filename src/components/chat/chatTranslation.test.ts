import { describe, expect, it } from "bun:test";

import { detectChatTranslationRequest } from "./chatTranslation";

describe("chat translation intent", () => {
  it("returns null for a normal question", () => {
    expect(detectChatTranslationRequest("Что обсуждали на созвоне?", [])).toBeNull();
  });

  it("extracts text after a colon and the requested language", () => {
    const request = detectChatTranslationRequest("Переведи на английский: Привет, как дела?", []);
    expect(request).toEqual({ text: "Привет, как дела?", targetLanguage: "en" });
  });

  it("extracts a fenced block", () => {
    const request = detectChatTranslationRequest("translate to German\n```\nGuten Morgen\n```", []);
    expect(request?.text).toBe("Guten Morgen");
    expect(request?.targetLanguage).toBe("de");
  });

  it("uses the previous message when the command references it", () => {
    const request = detectChatTranslationRequest("Переведи последний ответ на русский", [
      { role: "user", text: "Привет" },
      { role: "assistant", text: "Hello, how are you?" },
    ]);
    expect(request?.text).toBe("Hello, how are you?");
    expect(request?.targetLanguage).toBe("ru");
  });

  it("returns null for a reference without a previous message", () => {
    expect(detectChatTranslationRequest("переведи его", [])).toBeNull();
  });
});
