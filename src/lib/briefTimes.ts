// Exclude elapsed transcript timestamps and the app's separately rendered metadata.
const clock = /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?!\d|:\d)/g;

function normalizeClock(text: string): string {
  // Only interpret dotted numbers as times in explicit scheduling contexts.
  return text.replace(
    /(?<=(?:^|\s)(?:в|к|на|at|by) )([01]?\d|2[0-3])\.([0-5]\d)(?!\d|\.\d)/giu,
    "$1:$2",
  );
}

export function sourceTimes(text: string): string[] {
  return [
    ...new Set(
      (
        normalizeClock(text)
          .replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, "")
          .match(clock) ?? []
      ).map((time) => time.padStart(5, "0")),
    ),
  ];
}

export function verifyBriefTimes(brief: string, text: string, language: "ru" | "en"): string {
  const times = sourceTimes(text);
  const verified = normalizeClock(brief).replace(clock, (value) => {
    if (times.includes(value.padStart(5, "0"))) return value;
    const warning = language === "ru" ? "время требует проверки" : "time needs verification";
    const source = language === "ru" ? "в записи" : "in transcript";
    return times.length === 1 ? `[${warning}, ${source} ${times[0]}]` : `[${warning}]`;
  });
  const used = sourceTimes(verified);
  const alternatives = times.filter((time) =>
    used.some((value) => value.slice(0, 2) === time.slice(0, 2)),
  );
  if (!alternatives.some((time) => !used.includes(time))) return verified;
  const note =
    language === "ru"
      ? "Сверьте время. В расшифровке встречаются"
      : "Check the time. The transcript mentions";
  return `${verified}\n\n> ${note} ${alternatives.join(", ")}.`;
}
