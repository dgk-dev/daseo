import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  applyProjectWord,
  createProjectWordsReader,
  PROJECT_WORDS_FILE,
  projectWordInstructions,
} from "./project-words.js";

const WORDS = [{ word: "월마감", covers: "회계, 급여 확정" }];
let paseoHome: string;

beforeEach(() => {
  paseoHome = mkdtempSync(path.join(os.tmpdir(), "project-words-"));
});
afterEach(() => rmSync(paseoHome, { recursive: true, force: true }));

function createReader() {
  const logger = { info: vi.fn(), warn: vi.fn() };
  return { logger, read: createProjectWordsReader({ paseoHome, logger }) };
}

test("a missing file means no words and is logged once", async () => {
  const { logger, read } = createReader();
  expect(await read()).toEqual([]);
  expect(await read()).toEqual([]);
  expect(logger.info).toHaveBeenCalledTimes(1);
  expect(logger.warn).not.toHaveBeenCalled();
});

test("an invalid file means no words and is logged once", async () => {
  const { logger, read } = createReader();
  writeFileSync(path.join(paseoHome, PROJECT_WORDS_FILE), '[{"word":""}]');
  expect(await read()).toEqual([]);
  writeFileSync(path.join(paseoHome, PROJECT_WORDS_FILE), "not json");
  expect(await read()).toEqual([]);
  expect(logger.warn).toHaveBeenCalledTimes(1);
});

test("an edited file counts for the next name", async () => {
  const { read } = createReader();
  expect(await read()).toEqual([]);
  writeFileSync(path.join(paseoHome, PROJECT_WORDS_FILE), JSON.stringify(WORDS));
  expect(await read()).toEqual(WORDS);
});

test("the word goes in front once, and only when it is on the list", () => {
  expect(applyProjectWord("세무 자동화 진행도", "월마감", WORDS)).toBe("월마감 세무 자동화 진행도");
  expect(applyProjectWord("힘오피스 월마감 전수조사", "월마감", WORDS)).toBe(
    "힘오피스 월마감 전수조사",
  );
  expect(applyProjectWord("세무 자동화", "", WORDS)).toBe("세무 자동화");
  expect(applyProjectWord("세무 자동화", undefined, WORDS)).toBe("세무 자동화");
  expect(applyProjectWord("세무 자동화", "지어낸말", WORDS)).toBe("세무 자동화");
  expect(applyProjectWord("세무 자동화", "월마감", [])).toBe("세무 자동화");
});

test("without words the generator is asked nothing", () => {
  expect(projectWordInstructions([])).toEqual([]);
  expect(projectWordInstructions(WORDS).join("\n")).toContain("월마감: 회계, 급여 확정");
});
