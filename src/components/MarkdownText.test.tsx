import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MarkdownText } from "./MarkdownText";

test("formats Markdown and keeps generated HTML, URLs and images inert", () => {
  const view = renderToStaticMarkup(
    <MarkdownText
      text={`### Повестка

- **Демо**
- [Документ](https://example.com/doc)
- [Команда](javascript:alert)
- ![Превью](https://example.com/pixel.png)

<div><script>alert("html")</script></div>

| Задача | Срок |
| --- | --- |
| Демо | Пятница |`}
    />,
  );
  expect(view).toContain("<h3>Повестка</h3>");
  expect(view).toContain("<strong>Демо</strong>");
  expect(view).toContain("<table>");
  expect(view).toContain('href="https://example.com/doc"');
  expect(view).not.toContain("javascript:");
  expect(view).not.toContain("<script");
  expect(view).not.toContain("pixel.png");
});
