import { describe, expect, it } from "vitest";
import { buildRenderArgs, buildVideoFilter } from "./render";

describe("Hook con video independiente en el panel inferior", () => {
  const top = { expression: "if(lt(t,2),120,360)", cropWidth: 608, height: 1120 };
  const bottom = { expression: "if(lt(t,3),640,920)", cropWidth: 540, height: 960 };

  it("construye dos recortes de seguimiento separados y conserva el apilado Hook", () => {
    const graph = buildVideoFilter("follow", true, null, top, 12, null, 30, null, 800, null, bottom, true);

    expect(graph).toContain("[0:v]split=2[hooktopbgsrc][hooktopsrc]");
    expect(graph).toContain("if(lt(t,2),120,360)");
    expect(graph).toContain("[1:v]split=2[hooklowerbgsrc][hooklowersrc]");
    expect(graph).toContain("if(lt(t,3),640,920)");
    expect(graph).toContain("vstack=inputs=2");
    expect(graph).not.toContain("[hookimagebgsrc]");
  });

  it("mantiene intacta la composición Hook de imagen fija", () => {
    const graph = buildVideoFilter("follow", true, null, top, 12, null, 30, null, 800);
    expect(graph).toContain("[1:v]split=2[hookimagebgsrc][hookimagesrc]");
    expect(graph).not.toContain("hooklowerbgsrc");
  });

  it("busca el punto elegido, ignora el audio inferior y limita el render al clip", () => {
    const args = buildRenderArgs({
      input: "top.mp4",
      output: "hook.mp4",
      start: 20,
      duration: 12,
      layout: "follow",
      hasVideo: true,
      hasAudio: true,
      subtitlesFile: null,
      tracking: top,
      hookPanelHeight: 800,
      hookBottomVideoPath: "bottom.mp4",
      hookBottomVideoStartSeconds: 17.25,
      hookBottomVideoTracking: bottom,
    });

    const command = args.join(" ");
    expect(command).toContain("-ss 17.250 -stream_loop -1 -i bottom.mp4");
    expect(command).toContain("-map [v] -map 0:a:0?");
    expect(args.slice(-3)).toEqual(["-t", "12.000", "hook.mp4"]);
  });
});
