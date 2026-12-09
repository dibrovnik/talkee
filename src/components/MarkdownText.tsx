import { openUrl } from "@tauri-apps/plugin-opener";
import type { ReactElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const MARKDOWN_PLUGINS = [remarkGfm];

export function MarkdownText({ text }: { text: string }): ReactElement {
  return (
    <div className="ui-markdown">
      <ReactMarkdown
        skipHtml
        remarkPlugins={MARKDOWN_PLUGINS}
        components={{
          img: ({ alt }) => (alt ? <span>{alt}</span> : null),
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  void openUrl(href).catch(() => {});
                }}
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
