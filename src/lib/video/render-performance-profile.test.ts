import { describe, expect, it } from "vitest";
import { isRenderPerformanceProfile, resolveRenderEncoding } from "@/lib/video/render-performance-profile";

describe("render performance profiles", () => {
  it("sets CPU and encoder presets for all four profiles without changing output quality", () => {
    expect(resolveRenderEncoding("low", 16)).toEqual({ threads: 1, preset: "medium" });
    expect(resolveRenderEncoding("medium", 16)).toEqual({ threads: 2, preset: "medium" });
    expect(resolveRenderEncoding("fast", 16)).toEqual({ threads: 4, preset: "fast" });
    expect(resolveRenderEncoding("super_fast", 16)).toEqual({ threads: 8, preset: "superfast" });
  });

  it("caps thread use to the CPU capacity and validates saved profile values", () => {
    expect(resolveRenderEncoding("super_fast", 2)).toEqual({ threads: 2, preset: "superfast" });
    expect(resolveRenderEncoding("fast", 0)).toEqual({ threads: 1, preset: "fast" });
    expect(isRenderPerformanceProfile("medium")).toBe(true);
    expect(isRenderPerformanceProfile("turbo")).toBe(false);
  });
});
