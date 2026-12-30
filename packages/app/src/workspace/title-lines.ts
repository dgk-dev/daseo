export interface WorkspaceTitleLines {
  /** What a person recognises the session by: where it stands now, or its name without that. */
  main: string;
  /** The fixed name when `main` says something else; null when the name already is the main line. */
  secondary: string | null;
}

/**
 * The order of a session's two texts, for every place that shows them together (Daseo delta 186).
 * `name` is what the place calls the session: its fixed name, or the branch when it shows that.
 */
export function resolveWorkspaceTitleLines(input: {
  name: string;
  nowLine?: string | null;
}): WorkspaceTitleLines {
  const nowLine = input.nowLine?.trim();
  return nowLine ? { main: nowLine, secondary: input.name } : { main: input.name, secondary: null };
}
