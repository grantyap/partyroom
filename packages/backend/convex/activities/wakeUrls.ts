export function parseWakeUrls(raw: string | undefined): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!raw?.trim()) return result;
  for (const entry of raw.split(",")) {
    const separator = entry.indexOf("=");
    if (separator <= 0) continue;
    const queue = entry.slice(0, separator).trim();
    const url = entry.slice(separator + 1).trim();
    if (!queue || !url) continue;
    const list = result.get(queue) ?? [];
    list.push(url);
    result.set(queue, list);
  }
  return result;
}
