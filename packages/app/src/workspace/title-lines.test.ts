import { expect, it } from "vitest";
import { resolveWorkspaceTitleLines } from "@/workspace/title-lines";

it("leads with where the session stands and puts its name under it", () => {
  expect(resolveWorkspaceTitleLines({ name: "매장 안내", nowLine: " 초안 승인 대기 " })).toEqual({
    main: "초안 승인 대기",
    secondary: "매장 안내",
  });
});

it.each([null, undefined, "", "  "])("shows the name alone when the line is %j", (nowLine) => {
  expect(resolveWorkspaceTitleLines({ name: "매장 안내", nowLine })).toEqual({
    main: "매장 안내",
    secondary: null,
  });
});
