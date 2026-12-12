// Keep pasted links and their private query strings out of YouTube search.
// Require a path or query for bare domains so artists like will.i.am still work.
export function mediaLink(text: string): string | null {
  const value = text.trim();
  if (value.startsWith("//")) return `https:${value}`;
  if (/^(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?[/?#]\S*$/i.test(value)) {
    return `https://${value}`;
  }
  // requestMedia validates the scheme and rejects mixed text and URLs.
  if (/^[a-z][a-z0-9+.-]*:\S/i.test(value) || /https?:\/\//i.test(value)) return value;
  return null;
}
