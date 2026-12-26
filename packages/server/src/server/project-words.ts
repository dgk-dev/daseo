import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";

/**
 * Daseo delta 186: long projects the owner runs across many sessions carry one word at the front
 * of the session's name. The list is his, in `$PASEO_HOME/project-words.json`; without it, or when
 * a session does not clearly belong to one of them, names carry no word.
 */
const ProjectWordsSchema = z.array(
  z.object({ word: z.string().trim().min(1).max(20), covers: z.string().trim().min(1) }),
);

export type ProjectWord = z.infer<typeof ProjectWordsSchema>[number];
export type ReadProjectWords = () => Promise<readonly ProjectWord[]>;

export const PROJECT_WORDS_FILE = "project-words.json";

interface ProjectWordsLogger {
  info: (obj: object, msg?: string) => void;
  warn: (obj: object, msg?: string) => void;
}

/** Reads the file each time, so an edit counts for the next name. Each problem is logged once. */
export function createProjectWordsReader(options: {
  paseoHome: string;
  logger: ProjectWordsLogger;
}): ReadProjectWords {
  const filePath = path.join(options.paseoHome, PROJECT_WORDS_FILE);
  const logged = new Set<"missing" | "invalid">();
  return async () => {
    try {
      return ProjectWordsSchema.parse(JSON.parse(await fs.readFile(filePath, "utf8")));
    } catch (error) {
      const problem = (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid";
      if (!logged.has(problem)) {
        logged.add(problem);
        if (problem === "missing") {
          options.logger.info({ filePath }, "No project words file; names carry no project word");
        } else {
          options.logger.warn({ err: error, filePath }, "Ignoring invalid project words file");
        }
      }
      return [];
    }
  };
}

/** Prompt lines that ask for `projectWord`; none without words. */
export function projectWordInstructions(words: readonly ProjectWord[]): string[] {
  if (words.length === 0) return [];
  return [
    "Known long projects of the owner, one word each:",
    ...words.map(({ word, covers }) => `- ${word}: ${covers}`),
    "Also return 'projectWord'. When the main work of this session is one of the subjects listed for a project, in whatever language or spelling the subject is written, return that project's word exactly as written above. Return an empty string when the subject is only mentioned in passing or no project fits. Do not put the word into the title yourself.",
  ];
}

/** Puts the chosen word in front, only when it is on the list and not already in the title. */
export function applyProjectWord(
  title: string,
  chosen: string | undefined,
  words: readonly ProjectWord[],
): string {
  const word = words.find((entry) => entry.word === chosen?.trim())?.word;
  if (!word || !title.trim() || title.toLowerCase().includes(word.toLowerCase())) return title;
  return `${word} ${title.trim()}`;
}
