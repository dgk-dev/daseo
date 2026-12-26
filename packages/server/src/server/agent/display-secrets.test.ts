import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

import { collectSecretValues, hideSecrets } from "./display-secrets.js";

test.each([
  [`key known-value-Zq81xk`, "key [redacted]"],
  [`push ghp_${"a1".repeat(18)}`, "push [redacted]"],
  [
    `psql postgres://app:Fa/ke#P@ss@db.example/app`,
    "psql postgres://app:[redacted]@db.example/app",
  ],
  [
    `git clone https://${"q".repeat(20)}@git.example/r`,
    "git clone https://[redacted]@git.example/r",
  ],
  [`curl -H "Authorization: Bearer hunter2abc" x`, `curl -H "Authorization: Bearer [redacted]" x`],
  [`curl -u admin:hunter2 https://x`, "curl -u admin:[redacted] https://x"],
  [`PGPASSWORD=hunter2 psql`, "PGPASSWORD=[redacted] psql"],
  [`접속 비밀번호: hunter2 입니다`, "접속 비밀번호: [redacted] 입니다"],
  [`비번=hunter2`, "비번=[redacted]"],
  [`암호 : "two words"`, "암호 : [redacted]"],
  [`관리자패스워드: 1234`, "관리자패스워드: [redacted]"],
  [`login --password hunter2 -v`, "login --password [redacted] -v"],
  [`echo '-----BEGIN PRIVATE KEY-----\nMIIEfake`, "echo '[redacted]"],
])("%s", (text, expected) => {
  expect(hideSecrets(text, ["known-value-Zq81xk"])).toBe(expected);
});

test.each([
  "npm run typecheck",
  "max_tokens: 4096",
  "curl http://localhost:3000/a@b",
  "PASSWORD=$DB_PASSWORD deploy",
  "git clone git@github.com:a/b.git",
  "ssh://git@host/x",
  "비밀번호를 바꾸고 암호화: AES 설정을 확인했습니다",
  "비번 변경: 완료, 패스워드 정책 확인",
])("keeps %s", (text) => {
  expect(hideSecrets(text, [])).toBe(text);
});

test("known values come from credential names in the environment and in .env files", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "display-secrets-"));
  try {
    writeFileSync(
      path.join(directory, "a.env"),
      `export A_TOKEN="${"f".repeat(20)}"\nHOST=${"h".repeat(20)}\n`,
    );
    writeFileSync(path.join(directory, "notes.txt"), `B_TOKEN=${"n".repeat(20)}\n`);
    const env = { API_KEY: "e".repeat(24), SHORT_TOKEN: "abc", HOME: "/Users/someone/home" };
    expect(collectSecretValues(env, directory)).toEqual(["e".repeat(24), "f".repeat(20)]);
    expect(collectSecretValues({}, path.join(directory, "missing"))).toEqual([]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
