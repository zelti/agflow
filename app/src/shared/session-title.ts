/** A session's title: the first line of the first message the user sent it, shortened, so people can tell sessions apart. */
export function sessionTitle(text: string, max = 60): string | undefined {
  const line = text
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
