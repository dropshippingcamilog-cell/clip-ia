import { describe, expect, it } from "vitest";
import { channelAvatar, channelFieldsSchema, channelInitials, isAllowedAvatarUrl, isChannelLink, quickStartDefaults } from "./channels";

describe("channel profiles", () => {
  it("shows up to two initials when there is no logo", () => {
    expect(channelInitials("Millonarios Miami")).toBe("MM");
    expect(channelInitials("  gta  ")).toBe("GT");
    expect(channelInitials("Stream de Kick")).toBe("SD");
    expect(channelInitials("")).toBe("?");
  });

  it("starts the new-video form with the channel's mode", () => {
    expect(quickStartDefaults({ mode: "kick_streamer", duration: "tiktok", maxClips: 5 })).toEqual({ autoLayout: false, layout: "follow", contentMode: "kick_streamer", duration: "tiktok", maxClips: 5 });
    expect(quickStartDefaults({ mode: "auto" })).toMatchObject({ autoLayout: true, layout: "follow", contentMode: "general" });
    expect(quickStartDefaults({ mode: "follow", maxClips: 11 }).maxClips).toBe(12);
    expect(quickStartDefaults({ mode: "motion" })).toMatchObject({ layout: "motion", contentMode: "general", duration: "auto", maxClips: 8 });
    expect(quickStartDefaults({ mode: "exterior" })).toMatchObject({ autoLayout: false, layout: "exterior", contentMode: "general" });
    expect(quickStartDefaults(null)).toEqual({ autoLayout: false, layout: "follow", contentMode: "general", duration: "auto", maxClips: 8 });
  });

  it("checks the channel form", () => {
    expect(channelFieldsSchema.safeParse({ name: "GTA", color: "#7c5cff", sourceUrl: "", defaults: { mode: "kick_streamer", captionStyle: "clean" } }).success).toBe(true);
    expect(channelFieldsSchema.safeParse({ name: "Podcast", color: "#7c5cff", defaults: { captionStyle: "podcast", captionCustomization: { scale: 110, highlightColor: "#ffcc00", position: "top" } } }).success).toBe(true);
    expect(channelFieldsSchema.safeParse({ name: "Podcast", color: "#7c5cff", defaults: { renderPreset: "quality" } }).success).toBe(true);
    expect(channelFieldsSchema.safeParse({ name: "Podcast", color: "#7c5cff", defaults: { renderPreset: "ultra" } }).success).toBe(false);
    expect(channelFieldsSchema.safeParse({ name: "Podcast", color: "#7c5cff", defaults: { captionCustomization: { scale: 300 } } }).success).toBe(false);
    expect(channelFieldsSchema.safeParse({ name: " ", color: "#7c5cff", defaults: {} }).success).toBe(false);
    expect(channelFieldsSchema.safeParse({ name: "GTA", color: "red", defaults: {} }).success).toBe(false);
    expect(channelFieldsSchema.safeParse({ name: "GTA", color: "#7c5cff", defaults: { maxClips: 50 } }).success).toBe(false);
  });

  it("only downloads channel pictures from the platforms' image servers", () => {
    expect(isAllowedAvatarUrl("https://yt3.ggpht.com/abc=s900")).toBe(true);
    expect(isAllowedAvatarUrl("https://files.kick.com/images/user/1/profile.webp")).toBe(true);
    expect(isAllowedAvatarUrl("http://yt3.ggpht.com/abc")).toBe(false);
    expect(isAllowedAvatarUrl("https://evil.example/ggpht.com.png")).toBe(false);
    expect(isAllowedAvatarUrl("https://127.0.0.1/logo.png")).toBe(false);
  });

  it("accepts channel links of the supported platforms", () => {
    expect(isChannelLink("https://www.youtube.com/@canal")).toBe(true);
    expect(isChannelLink("https://kick.com/streamer")).toBe(true);
    expect(isChannelLink("https://example.com/@canal")).toBe(false);
  });

  it("picks the round YouTube avatar, or else the biggest square picture", () => {
    expect(channelAvatar([
      { id: "banner_uncropped", url: "https://yt3.googleusercontent.com/banner", width: 2560, height: 1440 },
      { id: "avatar_uncropped", url: "https://yt3.googleusercontent.com/avatar" },
    ])).toBe("https://yt3.googleusercontent.com/avatar");
    expect(channelAvatar([
      { url: "https://files.kick.com/small", width: 100, height: 100 },
      { url: "https://files.kick.com/big", width: 400, height: 400 },
      { url: "https://files.kick.com/wide", width: 1200, height: 300 },
    ])).toBe("https://files.kick.com/big");
    expect(channelAvatar([{ id: "avatar_uncropped", url: "https://evil.example/a.png" }])).toBeNull();
  });
});
