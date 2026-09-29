// Render the contract's Markdown subset. Raw HTML is escaped before parsing, and links
// must be http(s), so card text can't inject markup.
import { Marked } from "marked";

const md = new Marked({
  gfm: true,
  breaks: false,
  walkTokens(token) {
    if (token.type === "link" && !/^https?:\/\//i.test(token.href)) token.href = "#";
  },
});

function render(text: string, inline: boolean) {
  const safe = text.replace(/&(?![a-z]+;|#\d+;)/gi, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = (inline ? md.parseInline(safe) : md.parse(safe)) as string;
  return html.replace(/<a href=/g, '<a target="_blank" rel="noopener noreferrer" href=');
}

export function Md({ text, inline, className }: { text: string; inline?: boolean; className?: string }) {
  const Tag = inline ? "span" : "div";
  return <Tag className={className ? `md ${className}` : "md"} dangerouslySetInnerHTML={{ __html: render(text, !!inline) }} />;
}
