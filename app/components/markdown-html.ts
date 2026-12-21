// An optional word and newlines before a doctype used to be tried at *every*
// character, even without any HTML. Start at literal markers and scan the
// adjacent prefix once, retaining the existing fence and whitespace rules.
export function tryWrapHtmlCode(text: string) {
  if (text.includes("```")) return text;
  const marker = "<!DOCTYPE html>";
  let start = 0;
  let result = "";
  for (
    let at = text.indexOf(marker);
    at >= 0;
    at = text.indexOf(marker, start)
  ) {
    let prefix = at;
    while (prefix > start && /[\n\r]/.test(text[prefix - 1])) prefix--;
    while (prefix > start && /\w/.test(text[prefix - 1])) prefix--;
    if (prefix > start && text[prefix - 1] === "`") {
      result += text.slice(start, at) + marker;
    } else {
      result += text.slice(start, prefix) + "\n```html\n" + marker;
    }
    start = at + marker.length;
  }
  return (result + text.slice(start)).replace(
    /(<\/body>\s*<\/html>)[\n\r]*(`*)/g,
    (match, tags, ticks) => (ticks ? match : tags + "\n```\n"),
  );
}
