import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  platform: { OS: "android" as string },
  openURL: vi.fn<(url: string) => Promise<void>>(),
  openUrlInPackage: vi.fn<(url: string, packageName: string) => Promise<boolean>>(),
}));

vi.mock("react-native", () => ({ Platform: mocks.platform }));
vi.mock("@/constants/platform", () => ({ isWeb: false, isNative: true }));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => null }));
vi.mock("expo-linking", () => ({ openURL: mocks.openURL }));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "DaseoAppLinks" ? { openUrlInPackage: mocks.openUrlInPackage } : null,
}));

const { openExternalUrl, tryOpenExternalUrl } = await import("./open-external-url");

const COUPANG_URL = "https://www.coupang.com/vp/products/8556671403?itemId=1&vendorItemId=2";
const COUPANG_APP_URL = "coupang://product?pId=8556671403&itemId=1&vendorItemId=2";

describe("openExternalUrl on native", () => {
  beforeEach(() => {
    mocks.platform.OS = "android";
    mocks.openURL.mockReset().mockResolvedValue(undefined);
    mocks.openUrlInPackage.mockReset();
  });

  it("opens a Coupang product link in the Coupang app as its product link", async () => {
    mocks.openUrlInPackage.mockResolvedValue(true);

    await openExternalUrl(COUPANG_URL);

    expect(mocks.openUrlInPackage).toHaveBeenCalledTimes(1);
    expect(mocks.openUrlInPackage).toHaveBeenCalledWith(COUPANG_APP_URL, "com.coupang.mobile");
    expect(mocks.openURL).not.toHaveBeenCalled();
  });

  it("falls back to the browser once with the original link when the app takes no such link", async () => {
    mocks.openUrlInPackage.mockResolvedValue(false);

    await openExternalUrl(COUPANG_URL);

    expect(mocks.openUrlInPackage).toHaveBeenCalledTimes(1);
    expect(mocks.openUrlInPackage).toHaveBeenCalledWith(COUPANG_APP_URL, "com.coupang.mobile");
    expect(mocks.openURL).toHaveBeenCalledTimes(1);
    expect(mocks.openURL).toHaveBeenCalledWith(COUPANG_URL);
  });

  it("opens a Coupang search link in the app's search, and the browser keeps the https link", async () => {
    const searchUrl = "https://www.coupang.com/np/search?q=%EC%BB%A4%ED%8A%BC%EB%B4%89&page=2";
    mocks.openUrlInPackage.mockResolvedValue(false);

    await openExternalUrl(searchUrl);

    expect(mocks.openUrlInPackage).toHaveBeenCalledWith(
      "coupang://search?q=%EC%BB%A4%ED%8A%BC%EB%B4%89",
      "com.coupang.mobile",
    );
    expect(mocks.openURL).toHaveBeenCalledTimes(1);
    expect(mocks.openURL).toHaveBeenCalledWith(searchUrl);
  });

  it("hands other Coupang links to the app unchanged", async () => {
    const categoryUrl = "https://www.coupang.com/np/categories/178255";
    mocks.openUrlInPackage.mockResolvedValue(true);

    await openExternalUrl(categoryUrl);

    expect(mocks.openUrlInPackage).toHaveBeenCalledWith(categoryUrl, "com.coupang.mobile");
    expect(mocks.openURL).not.toHaveBeenCalled();
  });

  it("refuses a coupang: link from a caller before any app routing", async () => {
    await expect(tryOpenExternalUrl("coupang://search?q=tv")).resolves.toBe(false);

    expect(mocks.openUrlInPackage).not.toHaveBeenCalled();
    expect(mocks.openURL).not.toHaveBeenCalled();
  });

  it("falls back to the browser once when the native call throws", async () => {
    mocks.openUrlInPackage.mockRejectedValue(new Error("ReactContextLost"));

    await openExternalUrl(COUPANG_URL);

    expect(mocks.openUrlInPackage).toHaveBeenCalledTimes(1);
    expect(mocks.openURL).toHaveBeenCalledTimes(1);
    expect(mocks.openURL).toHaveBeenCalledWith(COUPANG_URL);
  });

  it("sends other links straight to the browser", async () => {
    await openExternalUrl("https://www.danawa.com/");

    expect(mocks.openUrlInPackage).not.toHaveBeenCalled();
    expect(mocks.openURL).toHaveBeenCalledWith("https://www.danawa.com/");
  });

  it("keeps iOS on the browser path for Coupang links", async () => {
    mocks.platform.OS = "ios";

    await openExternalUrl(COUPANG_URL);

    expect(mocks.openUrlInPackage).not.toHaveBeenCalled();
    expect(mocks.openURL).toHaveBeenCalledTimes(1);
    expect(mocks.openURL).toHaveBeenCalledWith(COUPANG_URL);
  });

  it("opens a Slack app link of the exact shape and rejects when no app takes it", async () => {
    const appLink = "slack://channel?team=T02004LSA0L&id=D0AQ557U7U2&message=1795129200.272279";

    await expect(tryOpenExternalUrl(appLink)).resolves.toBe(true);
    expect(mocks.openUrlInPackage).not.toHaveBeenCalled();
    expect(mocks.openURL).toHaveBeenCalledWith(appLink);

    mocks.openURL.mockRejectedValueOnce(new Error("No app"));
    await expect(tryOpenExternalUrl(appLink)).rejects.toThrow("No app");
  });

  it("refuses other slack: links and any other custom scheme", async () => {
    for (const url of [
      "slack://open?team=T02004LSA0L",
      "slack://channel?team=T02004LSA0L&id=D0AQ557U7U2&message=1795129200.272279&x=1",
      "paseo://settings",
    ]) {
      await expect(tryOpenExternalUrl(url)).resolves.toBe(false);
    }
    expect(mocks.openURL).not.toHaveBeenCalled();
  });

  it("still refuses non-web schemes before any app routing", async () => {
    await openExternalUrl("javascript:alert(1)");

    expect(mocks.openUrlInPackage).not.toHaveBeenCalled();
    expect(mocks.openURL).not.toHaveBeenCalled();
  });
});
