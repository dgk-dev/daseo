import { expect, test } from "../support/fixtures";
import type { Locator, Page } from "@playwright/test";
import { expectAgentIdle, expectAgentReadyToInterrupt } from "../support/helpers/agent-stream";
import {
  closeImageLightbox,
  dropFileOnComposer,
  dropFilesOnComposer,
  expectComposerVisible,
} from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** The same picture with a letter after its end, so each photo is told apart by its bytes. */
function photo(letter: string) {
  return {
    name: "photo.png",
    mimeType: "image/png",
    buffer: Buffer.concat([MINIMAL_PNG, Buffer.from(letter)]),
  };
}

/** A 1x1 bitmap: imported as JPEG, whose last byte is JPEG_END. */
const BITMAP = Buffer.from(
  "424d3a000000000000003600000028000000010000000100000001001800000000000400000000000000000000000000000000000000" +
    "0000ff00",
  "hex",
);
const JPEG_END = String.fromCharCode(0xd9);

const TEXT_FILE = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") };

function composerImages(page: Page): Locator {
  return page.getByTestId("composer-image-attachment-pill").filter({ visible: true });
}

/** The letters of the photos the pills show, left to right and row by row as painted. */
async function paintedLetters(pills: Locator): Promise<string> {
  return await pills.evaluateAll(async (elements) => {
    const painted = elements
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .sort((a, b) => Math.round((a.box.y - b.box.y) / 20) || a.box.x - b.box.x);
    const letters = await Promise.all(
      painted.map(async ({ element }) => {
        const source = element.querySelector("img")?.src;
        if (!source) return "?";
        const bytes = new Uint8Array(await (await fetch(source)).arrayBuffer());
        return String.fromCharCode(bytes[bytes.length - 1]);
      }),
    );
    return letters.join("");
  });
}

async function numbers(scope: Page | Locator): Promise<string> {
  const texts = await scope
    .getByTestId("attachment-image-number")
    .filter({ visible: true })
    .allTextContents();
  return texts.join(",");
}

async function attachPhotos(page: Page, letters: string): Promise<void> {
  for (const [index, letter] of [...letters].entries()) {
    await dropFileOnComposer(page, photo(letter));
    await expect(composerImages(page)).toHaveCount(index + 1);
  }
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The image has no box");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Presses on image `from` and moves over image `to`, without releasing. */
async function dragOver(page: Page, from: number, to: number): Promise<void> {
  const start = await center(composerImages(page).nth(from));
  const end = await center(composerImages(page).nth(to));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
}

test.describe("Composer image order", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("a dragged image takes its new number in the composer and in the sent message", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "image-order-",
      title: "Image order",
      model: "ten-second-stream",
    });
    try {
      await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
      await expectComposerVisible(page);
      await expectAgentIdle(page);

      await attachPhotos(page, "A");
      expect(await numbers(page)).toBe("");
      await dropFileOnComposer(page, TEXT_FILE);
      await expect(page.getByTestId("composer-file-attachment-pill")).toBeVisible();
      await dropFileOnComposer(page, photo("B"));
      await expect(composerImages(page)).toHaveCount(2);
      await dropFileOnComposer(page, photo("C"));
      await dropFileOnComposer(page, photo("D"));
      await expect(composerImages(page)).toHaveCount(4);
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("ABCD");
      expect(await numbers(page)).toBe("1,2,3,4");

      const filePlace = await center(page.getByTestId("composer-file-attachment-pill"));
      await dragOver(page, 2, 0);
      await expect(page.getByTestId("attachment-drop-slot")).toBeVisible();
      // Numbers follow the order the drop would give: A and B move back, C becomes the first.
      await expect.poll(() => numbers(page)).toBe("2,3,1,4");
      await page.mouse.up();
      await expect(page.getByTestId("attachment-drop-slot")).toHaveCount(0);
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("CABD");
      await expect.poll(() => numbers(page)).toBe("1,2,3,4");
      expect(await center(page.getByTestId("composer-file-attachment-pill"))).toEqual(filePlace);
      // The release after a drag is not a press.
      await expect(page.getByTestId("attachment-lightbox-close")).toHaveCount(0);

      const composer = page.getByRole("textbox", { name: "Message agent..." }).first();
      await composer.fill("The first image is C.");
      await composer.press("Enter");
      const sent = page.getByTestId("user-message").filter({ hasText: "The first image is C." });
      await expect(sent).toBeVisible();
      const sentImages = sent.getByRole("button", { name: /^Open image attachment/ });
      await expect(sentImages).toHaveCount(4);
      await expect.poll(() => paintedLetters(sentImages)).toBe("CABD");
      expect(await numbers(sent)).toBe("1,2,3,4");
      await expect(sentImages.first()).toHaveAccessibleName("Open image attachment, number 1");
    } finally {
      await agent.cleanup();
    }
  });

  test("dragging across rows, the keyboard, and a press keep their own jobs", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "image-order-rows-",
      title: "Image order rows",
      model: "ten-second-stream",
    });
    try {
      await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
      await expectComposerVisible(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await attachPhotos(page, "ABCDEFGHIJKL");
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("ABCDEFGHIJKL");
      expect(await numbers(page)).toBe("1,2,3,4,5,6,7,8,9,10,11,12");
      const first = await center(composerImages(page).first());
      const last = await center(composerImages(page).last());
      expect(last.y - first.y).toBeGreaterThan(40);

      await dragOver(page, 11, 0);
      await page.mouse.up();
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("LABCDEFGHIJK");

      // An image that arrives during a drag stays, and the drop still lands.
      await dragOver(page, 0, 3);
      await dropFileOnComposer(page, photo("M"));
      await expect(composerImages(page)).toHaveCount(13);
      await page.mouse.up();
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("ABCLDEFGHIJKM");

      // Shift+Arrow moves the focused image and keeps it focused; Enter still opens it.
      await composerImages(page).nth(3).focus();
      await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("ALBCDEFGHIJKM");
      await expect(composerImages(page).nth(1)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("attachment-lightbox-close")).toBeVisible();
      await closeImageLightbox(page);
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("ALBCDEFGHIJKM");
    } finally {
      await agent.cleanup();
    }
  });

  test("a cancelled drag moves nothing, opens nothing, and leaves the running agent alone", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "image-order-cancel-",
      title: "Image order cancel",
      model: "one-minute-stream",
    });
    try {
      await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
      await expectComposerVisible(page);
      await agent.client.sendAgentMessage(agent.agentId, "Keep running.");
      await expectAgentReadyToInterrupt(page);
      await attachPhotos(page, "ABC");
      const slot = page.getByTestId("attachment-drop-slot");
      // With images attached the composer shows no interrupt hint, so the agent itself tells.
      const working = page.getByTestId("turn-working-indicator");
      const lightbox = page.getByTestId("attachment-lightbox-close");

      await dragOver(page, 0, 2);
      await expect(slot).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(slot).toHaveCount(0);
      // A second press would stop the agent if the first had counted as the interrupt's.
      await page.keyboard.press("Escape");
      await page.waitForTimeout(1_000);
      await expect(working).toBeVisible();
      const first = await center(composerImages(page).first());
      await page.mouse.move(first.x, first.y);
      // Longer than the drag library itself holds back the click.
      await page.waitForTimeout(200);
      await page.mouse.up();
      await page.waitForTimeout(200);
      expect(await lightbox.count()).toBe(0);
      expect(await paintedLetters(composerImages(page))).toBe("ABC");

      await dragOver(page, 0, 2);
      await page.mouse.move(first.x, first.y - 300, { steps: 6 });
      await expect.poll(() => numbers(page)).toBe("1,2,3");
      await page.mouse.up();
      await expect(slot).toHaveCount(0);
      expect(await paintedLetters(composerImages(page))).toBe("ABC");
      await expect(lightbox).toHaveCount(0);

      await composerImages(page).first().hover();
      const remove = await center(
        page.getByRole("button", { name: "Remove image attachment" }).first(),
      );
      await page.mouse.move(remove.x, remove.y);
      await page.mouse.down();
      await page.mouse.move(remove.x + 8, remove.y, { steps: 4 });
      await expect(slot).toHaveCount(0);
      await page.mouse.up();
      await expect.poll(() => paintedLetters(composerImages(page))).toBe("BC");

      // With no drag, Escape twice is the interrupt as before.
      await expect(working).toBeVisible();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(working).toHaveCount(0);
    } finally {
      await agent.cleanup();
    }
  });

  test("images land in the order they were added, and one bad image does not lose the others", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // Only an image of a format the agent does not take is decoded on import: that one is slow.
    await page.addInitScript(() => {
      const decode = window.createImageBitmap.bind(window) as (
        ...args: unknown[]
      ) => Promise<ImageBitmap>;
      window.createImageBitmap = (async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        return await decode(...args);
      }) as typeof window.createImageBitmap;
    });
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "image-order-import-",
      title: "Image order import",
      model: "ten-second-stream",
    });
    try {
      await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
      await expectComposerVisible(page);
      await expectAgentIdle(page);
      const composer = page.getByRole("textbox", { name: "Message agent..." }).first();
      await composer.fill("Two photos.");

      await dropFileOnComposer(page, { name: "slow.bmp", mimeType: "image/bmp", buffer: BITMAP });
      await dropFileOnComposer(page, photo("B"));
      // Send waits for both.
      await composer.press("Enter");
      await expect(composerImages(page)).toHaveCount(2);
      await expect.poll(() => paintedLetters(composerImages(page))).toBe(`${JPEG_END}B`);
      await expect(page.getByTestId("user-message")).toHaveCount(0);

      await dropFilesOnComposer(page, [
        photo("C"),
        { name: "broken.bmp", mimeType: "image/bmp", buffer: Buffer.from("not an image") },
        photo("D"),
      ]);
      await expect(composerImages(page)).toHaveCount(4);
      await expect.poll(() => paintedLetters(composerImages(page))).toBe(`${JPEG_END}BCD`);
      await expect(page.getByTestId("app-toast-message")).toBeVisible();

      await composer.press("Enter");
      const sent = page.getByTestId("user-message").filter({ hasText: "Two photos." });
      await expect(sent.getByRole("button", { name: /^Open image attachment/ })).toHaveCount(4);
    } finally {
      await agent.cleanup();
    }
  });
});
