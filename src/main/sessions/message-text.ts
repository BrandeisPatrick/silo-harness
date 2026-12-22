// The text of a message's content, for the files here that measure, shorten and search it.

/** A message's text parts, one per line, and how many images it carries. */
export function textOf(content: unknown): { text: string; images: number } {
  if (typeof content === 'string') return { text: content, images: 0 };
  const texts: string[] = [];
  let images = 0;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part && typeof part === 'object' && 'text' in part) texts.push(String((part as { text: unknown }).text));
      else if (part && typeof part === 'object' && 'image_url' in part) images++;
    }
  }
  return { text: texts.join('\n'), images };
}
