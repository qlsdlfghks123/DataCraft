import { afterEach, describe, expect, it, vi } from "vitest";

import { imageFileName, saveFile } from "@/lib/charts/image";

describe("imageFileName", () => {
  it("keeps a plain name and adds the extension", () => {
    expect(imageFileName("지역별 매출")).toBe("지역별 매출.png");
  });

  it("replaces characters file systems refuse and squeezes spaces", () => {
    expect(imageFileName('매출/비용: "1분기"?')).toBe("매출 비용 1분기.png");
    expect(imageFileName("a\tb\u0000c")).toBe("a b c.png");
  });

  it("drops leading dots so the file is not hidden", () => {
    expect(imageFileName("..secret")).toBe("secret.png");
  });

  it("falls back to a name when nothing usable is left", () => {
    expect(imageFileName("  ")).toBe("차트.png");
    expect(imageFileName("///")).toBe("차트.png");
  });

  it("shortens long names", () => {
    expect(imageFileName("가".repeat(300))).toBe(`${"가".repeat(100)}.png`);
  });
});

describe("saveFile", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("downloads the file under the given name and releases it afterwards", () => {
    vi.useFakeTimers();
    const create = vi.fn(() => "blob:chart");
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const clicks: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push(this);
    });
    const blob = new Blob(["png"], { type: "image/png" });

    saveFile(blob, "지역별 매출.png");

    expect(create).toHaveBeenCalledWith(blob);
    expect(clicks).toHaveLength(1);
    expect(clicks[0].download).toBe("지역별 매출.png");
    expect(clicks[0].href).toBe("blob:chart");
    expect(clicks[0].isConnected).toBe(false);
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:chart");
  });
});
