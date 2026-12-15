import { expect, test } from "bun:test";
import { sourceTimes, verifyBriefTimes } from "./briefTimes";

test("rejects invented minutes without treating elapsed time as evidence", () => {
  const text = "[00:04:59] Гость 8: В 10:00, если вам удобно.";
  const result = verifyBriefTimes("17-го в 10:30. Встреча в 10:30.", text, "ru");
  expect(result).not.toContain("10:30");
  expect(result).toContain("10:00");
  expect(sourceTimes(text)).toEqual(["10:00"]);
});

test("keeps explicitly stated alternatives without guessing between them", () => {
  const text = "9:00 или 10:00";
  expect(verifyBriefTimes("09:00", text, "ru")).toBe("09:00");
  expect(verifyBriefTimes("10:30", text, "ru")).toBe("[время требует проверки]");
});

test("understands spoken scheduling notation without changing calendar dates", () => {
  expect(sourceTimes("Встреча 17.12.2026 в 10.00")).toEqual(["10:00"]);
  expect(verifyBriefTimes("В 10.30", "в 10.00", "ru")).not.toContain("10.30");
});

test("surfaces competing times even when the summary selected a real transcript value", () => {
  const result = verifyBriefTimes(
    "17-го в 10:30",
    "[00:04:59] В 10:00.\n[00:07:38] Тогда в 10:30.",
    "ru",
  );
  expect(result).toContain("Сверьте время");
  expect(result).toContain("10:00, 10:30");
});
