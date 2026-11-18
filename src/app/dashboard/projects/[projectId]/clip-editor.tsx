"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useRouter } from "next/navigation";
import { ClipTimeline } from "@/app/dashboard/projects/[projectId]/clip-timeline";
import type { ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import { clock, cropObjectPosition, zoomableLayout, emptyManualSplitDraft, followTargetLabel, groupManualKeyframes, manualCenterAt, manualKeyframesFromCameraPath, preciseClock, send } from "@/app/dashboard/projects/[projectId]/_clip-editor/helpers";
import { ClipOutputPanel } from "@/app/dashboard/projects/[projectId]/_clip-editor/output-panel";
import { CameraPathChart, EditorStepHeading, PreviewVideo, WindowPreview } from "@/app/dashboard/projects/[projectId]/_clip-editor/parts";
import type { CameraPathPreview, CaptionStyle, FacePreview, Layout, ManualFaceTarget, ManualMotionTarget, ManualSplitDraft, ManualTool, MotionTarget, NormalizedBox } from "@/app/dashboard/projects/[projectId]/_clip-editor/types";
import { useManualEditHistory } from "@/app/dashboard/projects/[projectId]/_clip-editor/use-manual-edit-history";
import { RenderExtrasPanel, sameExtras, savedExtras, type RenderExtras } from "@/app/dashboard/projects/[projectId]/_clip-editor/extras";
import { HookPicker } from "@/app/dashboard/projects/[projectId]/_clip-editor/hook-picker";
import { CaptionStyleSettings } from "@/app/caption-style-settings";
import { RenderPresetSettings } from "@/app/render-preset-settings";
import { ViralEditPanel } from "@/app/dashboard/projects/[projectId]/_clip-editor/viral-edit-panel";
import type { ViralEditOptions } from "@/lib/viral-edit/plan";
import { draftToMeme, MemePanel, memeToDraft, sameDraft, type MemeDraft } from "@/app/dashboard/projects/[projectId]/_clip-editor/meme-panel";
import { DEFAULT_MEME_STYLE, type MemeOption, type MemeStyle } from "@/lib/clips/humor";
import { HookMediaPicker } from "@/app/dashboard/hook-media-picker";
import { KingLeagueLogoPicker } from "@/app/dashboard/king-league-logo-picker";
import { fileMime, uploadHookPanel, uploadKingLeagueLogo, type HookPanelSelection } from "@/app/dashboard/upload-client";
import { initialRenderLayout } from "@/lib/clips/render-layout";
import { streamerPanelHeights } from "@/lib/video/tracking/streamer-panels";
import { DEFAULT_MANUAL_EDIT, DEFAULT_STREAMER_CAMERA, MAX_MANUAL_KEYFRAMES, manualCropWindow, manualOutputSize, streamerCameraAt, streamerCameraSegments, streamerCameraWindow, streamerGameAspect, streamerShareOf, validateManualSplitAreas, validateManualSplitGeometry, type ManualEditSettings, type ManualPoint, type ManualSplitShot } from "@/lib/clips/manual-edit";
import { activeCameraSegment, manualZoomAt, setCameraBox, setSceneCenter } from "@/lib/clips/streamer-edit";
import { StreamerTools } from "@/app/dashboard/projects/[projectId]/_clip-editor/streamer-tools";
import { captionOverridesForRange, type CaptionDraft } from "@/lib/clips/caption-edit";
import type { CaptionCustomization } from "@/lib/clips/caption-style";
import type { RenderPresetChoice } from "@/lib/video/render-presets";
import { describeTarget, shortcutFor } from "@/app/dashboard/projects/[projectId]/_clip-editor/editor-shortcuts";
import { TabIcon } from "@/app/dashboard/projects/[projectId]/_clip-editor/tab-icon";
import { OverviewTimeline } from "@/app/dashboard/projects/[projectId]/_clip-editor/overview-timeline";
import { buildTimeline } from "@/app/dashboard/projects/[projectId]/_clip-editor/timeline-model";
import { availableTabs, resolveTab, tabForHash, TAB_LABELS, type EditorTab } from "@/app/dashboard/projects/[projectId]/_clip-editor/editor-tabs";
import type { KickStreamerProfile } from "@/lib/clips/select";

// The editor's pieces live in ./_clip-editor: types, pure helpers, small views, the undo history and the output column.

export function ClipEditor({ projectId, assetId, clip, captionSegments = [], hasVideo, hookImageAvailable: initialHookImageAvailable = false, hookPanelKind: initialHookPanelKind = null, hookVideoUrl = null, hookVideoStartSeconds = 0, kingLeagueLogoAvailable: initialKingLeagueLogoAvailable = false, hookNote = null }: { projectId: string; assetId: string; clip: ClipView; captionSegments?: CaptionDraft[]; hasVideo: boolean; hookImageAvailable?: boolean; hookPanelKind?: "image" | "video" | null; hookVideoUrl?: string | null; hookVideoStartSeconds?: number; kingLeagueLogoAvailable?: boolean; hookNote?: string | null }) {
  const router = useRouter();
  const [layout, setLayout] = useState<Layout>(initialRenderLayout(clip.renderOptions));
  const [kickStreamerProfile, setKickStreamerProfile] = useState<KickStreamerProfile>(clip.renderOptions?.kickStreamerProfile ?? "normal");
  const [musicMode, setMusicMode] = useState(clip.renderOptions?.contentMode === "music");
  const [hookMode, setHookMode] = useState(clip.renderOptions?.contentMode === "hook");
  // Humor: the meme text drawn over the top of the clip (see _clip-editor/meme-panel).
  const [humorMode, setHumorMode] = useState(clip.renderOptions?.contentMode === "humor");
  const [kingLeagueMode, setKingLeagueMode] = useState(clip.renderOptions?.contentMode === "king_league_italy");
  const [movieStoryMode, setMovieStoryMode] = useState(clip.renderOptions?.contentMode === "movie_story");
  const [movieHighlightsMode, setMovieHighlightsMode] = useState(clip.renderOptions?.contentMode === "movie_highlights");
  const savedViralEdit = clip.renderOptions?.viralEdit ?? null;
  const [viralDraft, setViralDraft] = useState<ViralEditOptions | null>(savedViralEdit);
  const viralChanged = JSON.stringify(viralDraft) !== JSON.stringify(savedViralEdit);
  const savedMemeDraft = memeToDraft(clip.renderOptions?.memeText);
  const [memeDraft, setMemeDraft] = useState<MemeDraft>(savedMemeDraft);
  const [memeStyle, setMemeStyle] = useState<MemeStyle>(clip.renderOptions?.memeStyle ?? DEFAULT_MEME_STYLE);
  const [memeOptions, setMemeOptions] = useState<MemeOption[]>(clip.renderOptions?.memeOptions ?? []);
  const [hookPanelSelection, setHookPanelSelection] = useState<HookPanelSelection | null>(null);
  const [hookPanelAvailable, setHookPanelAvailable] = useState(initialHookImageAvailable);
  const [hookPanelKind, setHookPanelKind] = useState<"image" | "video" | null>(initialHookPanelKind);
  const [hookBottomStartSeconds, setHookBottomStartSeconds] = useState(clip.renderOptions?.hookBottomStartSeconds ?? hookVideoStartSeconds);
  const [kingLeagueLogo, setKingLeagueLogo] = useState<File | null>(null);
  const [kingLeagueLogoAvailable, setKingLeagueLogoAvailable] = useState(initialKingLeagueLogoAvailable);
  const [captionStyle, setCaptionStyle] = useState<CaptionStyle>(clip.renderOptions ? (clip.renderOptions.captions ? clip.renderOptions.captionStyle : clip.renderOptions.contentMode === "king_league_italy" ? "clean" : "none") : "bold");
  const [captionCustomization, setCaptionCustomization] = useState<CaptionCustomization>(clip.renderOptions?.captionCustomization ?? {});
  const [renderPreset, setRenderPreset] = useState<RenderPresetChoice>(clip.renderOptions?.renderPreset ?? "automatic");
  // Optional improvements: off unless the clip was last rendered with them switched on.
  const [extras, setExtras] = useState<RenderExtras>(() => savedExtras(clip.renderOptions));
  const [motionTarget, setMotionTarget] = useState<MotionTarget>(clip.renderOptions?.motionTarget ?? "auto");
  const savedManualEdit = clip.renderOptions?.manualEdit;
  const [manualMode, setManualMode] = useState(Boolean(savedManualEdit) && clip.renderOptions?.contentMode !== "king_league_italy");
  const { manualEdit, manualHistoryState, changeManualEdit, undoManualEdit, redoManualEdit, restoreManualEdit } = useManualEditHistory(savedManualEdit ?? DEFAULT_MANUAL_EDIT, manualMode);
  const [manualTool, setManualTool] = useState<ManualTool>("camera");
  // Streamer edit: the full-camera scene whose centre is being chosen on the picture.
  const [streamerSceneIndex, setStreamerSceneIndex] = useState<number | null>(null);
  const [manualSplitSlot, setManualSplitSlot] = useState<"top" | "bottom">("top");
  const [manualSplitDraft, setManualSplitDraft] = useState<ManualSplitDraft>(emptyManualSplitDraft);
  const [manualEditingSplitStart, setManualEditingSplitStart] = useState<number | null>(null);
  const [manualCreatingSplit, setManualCreatingSplit] = useState(false);
  const [manualMessage, setManualMessage] = useState("");
  const savedMotionTargets = clip.renderOptions?.motionFollowTargets ?? (clip.renderOptions?.motionFollowTarget ? [clip.renderOptions.motionFollowTarget] : []);
  const [motionFollowTargets, setMotionFollowTargets] = useState<ManualMotionTarget[]>(savedMotionTargets);
  const savedFollowTargets: ManualFaceTarget[] = clip.renderOptions?.followTargets ?? (clip.renderOptions?.followTarget ? [clip.renderOptions.followTarget] : []);
  const [followTargets, setFollowTargets] = useState<ManualFaceTarget[]>(savedFollowTargets);
  const [selectedFollowIndex, setSelectedFollowIndex] = useState(0);
  const [title, setTitle] = useState(clip.title);
  const [start, setStart] = useState(clip.startSeconds.toFixed(3));
  const [end, setEnd] = useState(clip.endSeconds.toFixed(3));
  const savedCaptionDrafts = clip.renderOptions?.captionOverrides?.map((segment) => ({ start: clip.startSeconds + segment.start, end: clip.startSeconds + segment.end, text: segment.text })) ?? null;
  const captionBaseline = savedCaptionDrafts ?? captionSegments;
  const [captionDrafts, setCaptionDrafts] = useState<CaptionDraft[]>(() => captionBaseline.map((segment) => ({ ...segment })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [cameraPath, setCameraPath] = useState<{ key: string; value: CameraPathPreview } | null>(null);
  const [pathBusy, setPathBusy] = useState(false);
  const [pathMessage, setPathMessage] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [motionPreviewOpen, setMotionPreviewOpen] = useState(false);
  const [objectSelectMode, setObjectSelectMode] = useState(false);
  const [markingSubjectIndex, setMarkingSubjectIndex] = useState<number | null>(null);
  const [motionDraftBox, setMotionDraftBox] = useState<NormalizedBox | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewMessage, setPreviewMessage] = useState("");
  const [previewFaces, setPreviewFaces] = useState<FacePreview[]>([]);
  const [previewSize, setPreviewSize] = useState<{ width: number; height: number } | null>(null);
  const [previewTime, setPreviewTime] = useState(0);
  const [scrubPreview, setScrubPreview] = useState<{ time: number; ratio: number } | null>(null);
  const [sourcePaused, setSourcePaused] = useState(true);
  const objectDragStart = useRef<{ x: number; y: number } | null>(null);
  const markingTime = useRef<number | null>(null);
  const sourceVideo = useRef<HTMLVideoElement>(null);
  const rendering = clip.renderState === "queued" || clip.renderState === "running";

  const numericStart = Number(start);
  const numericEnd = Number(end);
  const selectionStart = Number.isFinite(numericStart) ? numericStart : clip.startSeconds;
  const selectionEnd = Number.isFinite(numericEnd) && numericEnd > selectionStart ? numericEnd : clip.endSeconds;
  const rangeChanged = numericStart !== clip.startSeconds || numericEnd !== clip.endSeconds;
  const captionDraftsChanged = JSON.stringify(captionDrafts) !== JSON.stringify(captionBaseline);
  const captionOverridesForCurrentRange = captionOverridesForRange(captionDrafts, captionSegments, numericStart, numericEnd);
  const captionOverridesForSave = captionDraftsChanged || (rangeChanged && Boolean(savedCaptionDrafts?.length)) ? captionOverridesForCurrentRange : undefined;
  const followTargetsChanged = JSON.stringify(followTargets) !== JSON.stringify(savedFollowTargets);
  const motionTargetsChanged = JSON.stringify(motionFollowTargets) !== JSON.stringify(savedMotionTargets);
  const manualEditChanged = manualMode !== Boolean(savedManualEdit) || (manualMode && JSON.stringify(manualEdit) !== JSON.stringify(savedManualEdit ?? DEFAULT_MANUAL_EDIT));
  const dirty = title.trim() !== clip.title || rangeChanged || followTargetsChanged || motionTargetsChanged || manualEditChanged || captionDraftsChanged || Boolean(hookPanelSelection) || (hookMode && hookPanelKind === "video" && hookBottomStartSeconds !== (clip.renderOptions?.hookBottomStartSeconds ?? hookVideoStartSeconds));
  const renderSettingsChanged = layout !== (clip.renderOptions?.layout ?? "follow")
    || (layout === "kick_streamer" && kickStreamerProfile !== (clip.renderOptions?.kickStreamerProfile ?? "normal"))
    || musicMode !== (clip.renderOptions?.contentMode === "music")
    || hookMode !== (clip.renderOptions?.contentMode === "hook")
    || humorMode !== (clip.renderOptions?.contentMode === "humor")
    || kingLeagueMode !== (clip.renderOptions?.contentMode === "king_league_italy")
    || movieStoryMode !== (clip.renderOptions?.contentMode === "movie_story")
    || movieHighlightsMode !== (clip.renderOptions?.contentMode === "movie_highlights")
    || (humorMode && (!sameDraft(memeDraft, savedMemeDraft) || memeStyle !== (clip.renderOptions?.memeStyle ?? DEFAULT_MEME_STYLE)))
    || captionStyle !== (clip.renderOptions ? (clip.renderOptions.captions ? clip.renderOptions.captionStyle : "none") : "bold")
    || JSON.stringify(captionCustomization) !== JSON.stringify(clip.renderOptions?.captionCustomization ?? {})
    || renderPreset !== (clip.renderOptions?.renderPreset ?? "automatic")
    || motionTarget !== (clip.renderOptions?.motionTarget ?? "auto")
    || !sameExtras(extras, savedExtras(clip.renderOptions))
    || manualEditChanged
    || captionDraftsChanged;

  useEffect(() => {
    if (!rendering) return;
    const timer = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(timer);
  }, [rendering, router]);

  // The editor is split in tabs. Every tab stays mounted (just hidden) so nothing is lost when switching.
  const [requestedTab, setRequestedTab] = useState<EditorTab>("trim");
  const tabs = availableTabs({ hasVideo, humorMode, manualMode, kingLeagueMode, followLayout: layout === "follow" });
  const activeTab = resolveTab(requestedTab, tabs);
  // Whether a player of the original video is on screen (the timeline can move it).
  const sourcePlayerOpen = hasVideo && (manualMode || ((layout === "follow" || layout === "exterior" || layout === "kick_streamer") && previewOpen) || (layout === "motion" && motionPreviewOpen));
  // A link such as «…/edit#editor-hook» opens its tab.
  useEffect(() => {
    const open = () => {
      const target = tabForHash(window.location.hash);
      if (!target) return;
      setRequestedTab(target);
      const id = window.location.hash.slice(1);
      setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: "start" }), 0);
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);

  useEffect(() => {
    const trackingPreviewOpen = manualMode || ((layout === "follow" || layout === "exterior" || layout === "kick_streamer") && previewOpen) || (layout === "motion" && motionPreviewOpen);
    if (!trackingPreviewOpen) return;
    const video = sourceVideo.current;
    if (!video) return;
    const seekToClip = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) setPreviewSize({ width: video.videoWidth, height: video.videoHeight });
      video.currentTime = Math.min(numericStart, Math.max(0, video.duration - 0.1));
    };
    setSourcePaused(video.paused);
    if (video.readyState >= 1) seekToClip();
    else video.addEventListener("loadedmetadata", seekToClip, { once: true });
    return () => video.removeEventListener("loadedmetadata", seekToClip);
  }, [layout, manualMode, motionPreviewOpen, numericStart, previewOpen]);

  function cameraPathKey(mode: "follow" | "exterior" | "motion" | "kick_streamer" | "crop") {
    const targets = followTargets.slice(0, 2);
    return [clip.id, title.trim(), numericStart, numericEnd, mode, mode === "motion" ? motionTarget : "", mode !== "motion" ? JSON.stringify(targets) : "", mode === "motion" ? JSON.stringify(motionFollowTargets) : "", mode === "follow" ? hookMode ? "hook" : musicMode ? "music" : "" : ""].join(":");
  }

  function clearCameraPath() {
    setCameraPath(null);
    setPathMessage("");
  }

  function cancelObjectMarking() {
    setObjectSelectMode(false);
    setMarkingSubjectIndex(null);
    markingTime.current = null;
    objectDragStart.current = null;
    setMotionDraftBox(null);
  }

  function returnToFrameChoice() {
    setObjectSelectMode(false);
    objectDragStart.current = null;
    markingTime.current = null;
    setMotionDraftBox(null);
    if (markingSubjectIndex !== null) {
      setPreviewMessage(`Sujeto ${markingSubjectIndex + 1} seleccionado. Usa los controles para elegir otro fotograma.`);
    }
  }

  function changeRange(nextStart: number, nextEnd: number) {
    cancelObjectMarking();
    setStart(nextStart.toFixed(3));
    setEnd(nextEnd.toFixed(3));
    setFollowTargets([]);
    setMotionFollowTargets([]);
    resetManualMarks();
    clearCameraPath();
  }

  async function persistClip() {
    let panelKindToSave = hookPanelKind;
    let bottomStartToSave = hookBottomStartSeconds;
    if (hookMode && hookPanelSelection) {
      const savedPanel = await uploadHookPanel(projectId, assetId, hookPanelSelection);
      panelKindToSave = savedPanel.kind;
      bottomStartToSave = hookPanelSelection.startSeconds;
      setHookPanelAvailable(true);
      setHookPanelKind(savedPanel.kind);
      setHookBottomStartSeconds(hookPanelSelection.startSeconds);
      setHookPanelSelection(null);
    }
    if (!dirty) return;
    if (!Number.isFinite(numericStart) || !Number.isFinite(numericEnd) || numericEnd - numericStart < 3 || numericEnd - numericStart > 180) {
      throw new Error("El recorte debe durar entre 3 y 180 segundos.");
    }
    await send(`/api/clips/${clip.id}`, "PATCH", {
      title: title.trim(),
      startSeconds: numericStart,
      endSeconds: numericEnd,
      ...(hookMode && panelKindToSave === "video" ? { hookBottomStartSeconds: bottomStartToSave } : {}),
      ...(rangeChanged || followTargetsChanged ? { followTargets: rangeChanged || !followTargets.length ? null : followTargets } : {}),
      ...(rangeChanged || motionTargetsChanged ? { motionFollowTargets: rangeChanged || !motionFollowTargets.length ? null : motionFollowTargets } : {}),
      ...(rangeChanged || manualEditChanged ? { manualEdit: manualMode ? manualEdit : null } : {}),
      ...(captionOverridesForSave !== undefined ? { captionOverrides: captionOverridesForSave } : {}),
    });
    if (rangeChanged) {
      setFollowTargets([]);
      setMotionFollowTargets([]);
      clearCameraPath();
      if (sourceVideo.current && sourceVideo.current.readyState >= 1) sourceVideo.current.currentTime = numericStart;
    }
    setStart(numericStart.toFixed(3));
    setEnd(numericEnd.toFixed(3));
  }

  async function save() {
    if (manualMode && manualGeometryBlock) {
      setMessage(manualGeometryBlock);
      return;
    }
    const applyManualEdit = manualMode && manualEditChanged;
    setBusy(true);
    setMessage("");
    try {
      await persistClip();
      if (applyManualEdit) {
        await startRenderJob();
        setMessage("Cambios manuales guardados. El clip se está renderizando con el encuadre actualizado.");
      } else {
        setMessage("Cambios guardados.");
        router.refresh();
      }
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudieron guardar los cambios.");
    } finally {
      setBusy(false);
    }
  }

  /** `overrides`: improvements to take from this call instead of the saved choice (a hook just saved turns the flash-forward on). */
  async function startRenderJob(overrides: Partial<RenderExtras> = {}, viralOverride?: ViralEditOptions | null) {
    const viral = viralOverride !== undefined ? viralOverride : viralDraft;
    if (hookMode && !hookPanelAvailable && !hookPanelSelection) throw new Error("Adjunta una imagen o un video para el panel inferior del modo Hook.");
    if (kingLeagueMode && !kingLeagueLogoAvailable && !kingLeagueLogo) throw new Error("Adjunta el logo de campaña para usar el modo King League Italy.");
    if (kingLeagueMode && kingLeagueLogo) {
      await uploadKingLeagueLogo(assetId, kingLeagueLogo);
      setKingLeagueLogoAvailable(true);
      setKingLeagueLogo(null);
    }
    await send(`/api/clips/${clip.id}/render`, "POST", {
      layout,
      ...(layout === "kick_streamer" ? { kickStreamerProfile } : {}),
      captions: kingLeagueMode || movieStoryMode || captionStyle !== "none",
      captionStyle: captionStyle === "none" ? (kingLeagueMode ? "clean" : "bold") : captionStyle,
      captionCustomization,
      renderPreset: renderPreset === "automatic" ? null : renderPreset,
      ...(captionDraftsChanged || savedCaptionDrafts?.length ? { captionOverrides: captionOverridesForCurrentRange } : {}),
      ...extras,
      ...overrides,
      contentMode: hookMode ? "hook" : musicMode ? "music" : humorMode ? "humor" : kingLeagueMode ? "king_league_italy" : movieStoryMode ? "movie_story" : movieHighlightsMode ? "movie_highlights" : null,
      ...(movieStoryMode ? { busyScene: true } : {}),
      // Humor: the meme text and its look; the cuts that move the timeline (flash-forward, cut pauses) stay off so the text lands where it was set.
      ...(layout === "follow" && humorMode ? { contentMode: "humor" as const, coldOpen: false, tightenPauses: false, plainHook: false, memeText: draftToMeme(memeDraft), memeStyle, ...(memeOptions.length ? { memeOptions } : {}) } : {}),
      ...(layout === "follow" && musicMode ? { contentMode: "music" as const, autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never" as const, busyScene: false } : {}),
      ...(layout === "follow" && hookMode ? { contentMode: "hook" as const, autoZoom: false, smoothCamera: true, splitMode: "never" as const } : {}),
      ...(layout === "follow" && kingLeagueMode ? { contentMode: "king_league_italy" as const, autoZoom: false, smoothCamera: true, splitMode: "auto" as const } : {}),
      ...(layout === "follow" && movieHighlightsMode ? { contentMode: "movie_highlights" as const, autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never" as const } : {}),
      ...(kingLeagueMode ? { autoLayout: false } : {}),
      ...((layout === "follow" && !musicMode || layout === "exterior" || layout === "kick_streamer") && followTargets.length && !rangeChanged ? { followTargets: followTargets.slice(0, 2) } : {}),
      ...(layout === "motion" ? { motionTarget, ...(!rangeChanged && motionFollowTargets.length ? { motionFollowTargets } : {}) } : {}),
      manualEdit: hookMode || humorMode ? null : manualMode ? manualEdit : null,
      // "Edición viral": sent only when changed here (empty texts are left out); null turns it off.
      ...(viralOverride !== undefined || viralChanged ? { viralEdit: viral ? { ...viral, ...(viral.plan ? { plan: { ...viral.plan, effects: viral.plan.effects.filter((effect) => effect.type !== "text" || effect.text.trim()) } } : {}) } : null } : {}),
    });
    router.refresh();
  }

  async function render(overrides: Partial<RenderExtras> = {}, viralOverride?: ViralEditOptions | null) {
    if (manualMode && manualGeometryBlock) {
      setMessage(manualGeometryBlock);
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await persistClip();
      await startRenderJob(overrides, viralOverride);
      setMessage("Render iniciado. El estado se actualizará aquí automáticamente.");
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo iniciar el render.");
    } finally {
      setBusy(false);
    }
  }

  /** `streamerPanels`: in streamer mode, ask for the webcam overlay and the game position instead of a face path. */
  async function analyzeCameraPath(mode: "follow" | "exterior" | "motion" | "kick_streamer" | "crop", options: { streamerPanels?: boolean } = {}): Promise<CameraPathPreview | null> {
    const selectedFollowTargets = rangeChanged ? [] : followTargets;
    const selectedMotionTargets = rangeChanged ? [] : motionFollowTargets;
    const streamerPanels = mode === "kick_streamer" && options.streamerPanels === true;
    const key = cameraPathKey(mode) + (streamerPanels ? ":panels" : "");
    setPathBusy(true);
    setPathMessage("");
    try {
      await persistClip();
      const response = await fetch(`/api/clips/${clip.id}/tracking-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ mode: "path", layout: mode, motionTarget, ...(mode === "follow" && hookMode ? { contentMode: "hook" } : mode === "follow" && musicMode ? { contentMode: "music" } : {}), ...(streamerPanels ? { streamerPanels: true } : {}), ...((mode === "follow" && !musicMode || mode === "exterior" || mode === "kick_streamer") && selectedFollowTargets.length ? { followTargets: selectedFollowTargets.slice(0, 2) } : {}), ...(mode === "motion" && selectedMotionTargets.length ? { motionFollowTargets: selectedMotionTargets } : {}) }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo previsualizar el seguimiento.");
      setCameraPath({ key, value: payload as CameraPathPreview });
      if (mode === "motion" && selectedMotionTargets.length && (payload.manualTrackedTargets ?? 0) < selectedMotionTargets.length) {
        setPathMessage(selectedMotionTargets.length > 1
          ? "No se pudieron mantener los dos sujetos durante todo el clip. Revisa la ruta antes de renderizar."
          : "No se pudo mantener el sujeto marcado durante todo el clip. Revisa la ruta antes de renderizar.");
      }
      if ((mode === "follow" || mode === "exterior" || mode === "kick_streamer") && selectedFollowTargets.length && (payload.manualTrackedTargets ?? 0) < selectedFollowTargets.length) {
        setPathMessage(selectedFollowTargets.length > 1
          ? "No se reconocieron las dos caras en el fotograma marcado. Vuelve a elegirlas en un momento donde ambas se vean claras."
          : "No se reconoció la cara marcada. Vuelve a elegirla en un fotograma más claro.");
      }
      return payload as CameraPathPreview;
    } catch (caught) {
      setCameraPath(null);
      setPathMessage(caught instanceof Error ? caught.message : "No se pudo previsualizar el seguimiento.");
      return null;
    } finally {
      setPathBusy(false);
    }
  }

  /** The camera saved by the clip's last automatic render, or null when it has none or no longer matches. */
  async function loadRenderedCameraPath(mode: "follow" | "exterior" | "motion" | "kick_streamer" | "crop"): Promise<CameraPathPreview | null> {
    try {
      const response = await fetch(`/api/clips/${clip.id}/tracking-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ mode: "path", layout: mode, motionTarget, useRendered: true }),
      });
      if (!response.ok) return null;
      const payload = await response.json().catch(() => null) as CameraPathPreview | null;
      return payload?.rendered && payload.points?.length ? payload : null;
    } catch {
      return null;
    }
  }

  /** Turns the streamer layout (webcam on top, game below) on or off in the manual editor. */
  async function setManualStreamerLayout(on: boolean) {
    if (!on) {
      changeManualEdit((current) => ({ ...current, streamer: undefined }), "streamer-off");
      setManualTool("camera");
      setManualMessage("Ahora el clip usa una sola toma. Los puntos amarillos mueven el encuadre completo.");
      return;
    }
    const key = cameraPathKey("kick_streamer") + ":panels";
    setManualMessage("Buscando la cámara del streamer y el juego…");
    const path = cameraPath?.key === key ? cameraPath.value : await analyzeCameraPath("kick_streamer", { streamerPanels: true });
    const camera = path?.streamer?.camera ?? DEFAULT_STREAMER_CAMERA;
    // Points that followed the streamer's face would put the webcam in the game panel: start the game where the analysis found it.
    const gameKeyframes = path?.streamer ? manualKeyframesFromCameraPath(path) : null;
    changeManualEdit((current) => ({ ...current, format: "portrait", splitShots: [], keyframes: gameKeyframes ?? current.keyframes, streamer: { camera, ...(path?.streamer?.cameraShots?.length ? { cameraShots: path.streamer.cameraShots } : {}) } }), "streamer-on");
    setManualTool("streamer");
    setManualMessage(path?.streamer
      ? "Cámara del streamer arriba (turquesa) y juego abajo (amarillo). Pulsa la imagen para mover la webcam, o cambia a «Juego» para mover la toma del juego."
      : "No se detectó una webcam fija. Pulsa sobre la cámara del streamer para colocar el recuadro turquesa.");
  }

  async function enterManualMode() {
    setManualMode(true);
    const hasExistingManualWork = Boolean(savedManualEdit)
      || manualEdit.keyframes.length > 0
      || manualEdit.splitShots.length > 0
      || manualEdit.format !== DEFAULT_MANUAL_EDIT.format
      || manualEdit.zoom !== DEFAULT_MANUAL_EDIT.zoom;
    if (hasExistingManualWork) {
      setManualMessage("Se conservaron tus ajustes manuales. Puedes seguir modificando los puntos y las divisiones.");
      return;
    }

    if (layout === "blur") {
      setManualMessage("El modo de cuadro completo con fondo no genera una ruta de cámara automática. La edición manual empieza centrada; marca los momentos que quieras encuadrar.");
      return;
    }

    const automaticMode = layout === "crop" ? "crop" : layout === "motion" ? "motion" : layout === "kick_streamer" ? "kick_streamer" : layout === "exterior" ? "exterior" : "follow";
    // Streamer mode edits two boxes: the webcam (shown on top) and the game (below), never a single strip.
    const streamerMode = automaticMode === "kick_streamer";
    const key = cameraPathKey(automaticMode) + (streamerMode ? ":panels" : "");
    setManualMessage(streamerMode ? "Buscando la cámara del streamer y el juego…" : "Cargando el encuadre automático como puntos editables…");
    // Start from the camera the clip was actually rendered with, so manual editing matches what the clip shows.
    // Only an unchanged clip can use it; otherwise (or for clips rendered before it was saved) analyse again.
    const unchanged = !rangeChanged && !followTargetsChanged && !motionTargetsChanged;
    const savedRender = unchanged ? await loadRenderedCameraPath(automaticMode) : null;
    const renderedPath = streamerMode && !savedRender?.streamer ? null : savedRender;
    const path = renderedPath ?? (cameraPath?.key === key ? cameraPath.value : await analyzeCameraPath(automaticMode, { streamerPanels: streamerMode }));
    if (streamerMode) {
      const camera = path?.streamer?.camera ?? DEFAULT_STREAMER_CAMERA;
      const gameKeyframes = path?.streamer ? manualKeyframesFromCameraPath(path) : [];
      const cameraShots = path?.streamer?.cameraShots ?? [];
      changeManualEdit((current) => ({ ...current, format: "portrait", zoom: 1, keyframes: gameKeyframes, splitShots: [], streamer: { camera, ...(cameraShots.length ? { cameraShots } : {}) } }), "load-streamer-layout");
      setManualTool("camera");
      setManualMessage(path?.streamer
        ? cameraShots.length
          ? `Se encontró la cámara del streamer en ${cameraShots.length + 1} posiciones distintas durante el clip (cada cambio aparece en «La cámara cambia de lugar»). Revisa que cada una quede bien y ajusta lo que haga falta.`
          : `Se encontró la cámara del streamer (recuadro turquesa, irá arriba) y el juego (recuadro amarillo, irá abajo). Usa «Cámara del streamer» para mover o agrandar la webcam, y «Juego» para mover la toma del juego.`
        : "No se detectó una webcam fija en este video. Coloca el recuadro turquesa sobre la cámara del streamer con «Cámara del streamer» y el amarillo sobre el juego con «Juego».");
      return;
    }
    const keyframes = path ? manualKeyframesFromCameraPath(path) : [];
    if (!path || !keyframes.length) {
      setManualMessage("No se pudo recuperar el recorrido automático. Puedes crear los puntos manualmente desde el fotograma actual.");
      return;
    }
    const splitShots = (path.splits ?? []).slice(0, 20);
    changeManualEdit((current) => ({ ...current, format: "portrait", zoom: 1, keyframes, splitShots, streamer: undefined }), "load-automatic-path");
    const modeLabel = automaticMode === "follow" ? "seguimiento del hablante"
      : automaticMode === "motion" ? "seguimiento del movimiento" : "recorte fijo";
    const loaded = `${keyframes.length} puntos${splitShots.length ? ` y ${splitShots.length} divisiones` : ""}`;
    setManualMessage(path.rendered
      ? `Se cargó la cámara exacta del clip renderizado (${modeLabel}) con ${loaded}. Puedes moverlos o corregir sus tramos.`
      : `Se cargó el ${modeLabel} automático con ${loaded}. Vuelve a renderizar en automático si quieres partir exactamente del clip actual. Puedes moverlos o corregir sus tramos.`);
  }

  function normalizedPointerPoint(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
  }

  function beginObjectSelection(event: PointerEvent<HTMLDivElement>) {
    if (!objectSelectMode) return;
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = normalizedPointerPoint(event);
    objectDragStart.current = point;
    setMotionDraftBox({ x: point.x, y: point.y, width: 0, height: 0 });
  }

  function updateObjectSelection(event: PointerEvent<HTMLDivElement>) {
    const origin = objectDragStart.current;
    if (!objectSelectMode || !origin) return;
    const point = normalizedPointerPoint(event);
    setMotionDraftBox({ x: Math.min(origin.x, point.x), y: Math.min(origin.y, point.y), width: Math.abs(point.x - origin.x), height: Math.abs(point.y - origin.y) });
  }

  function finishObjectSelection(event: PointerEvent<HTMLDivElement>) {
    const origin = objectDragStart.current;
    if (!objectSelectMode || !origin) return;
    const point = normalizedPointerPoint(event);
    objectDragStart.current = null;
    const box = { x: Math.min(origin.x, point.x), y: Math.min(origin.y, point.y), width: Math.abs(point.x - origin.x), height: Math.abs(point.y - origin.y) };
    if (box.width < 0.015 || box.height < 0.015) {
      setPreviewMessage("Arrastra un recuadro alrededor del objeto para marcarlo.");
      setMotionDraftBox(null);
      return;
    }
    const duration = Math.max(0, selectionEnd - selectionStart);
    const selectedTime = markingTime.current ?? sourceVideo.current?.currentTime ?? selectionStart;
    const relativeTime = Math.max(0, Math.min(duration, selectedTime - selectionStart));
    const targetIndex = markingSubjectIndex ?? motionFollowTargets.length;
    if (targetIndex > motionFollowTargets.length || (targetIndex === motionFollowTargets.length && motionFollowTargets.length >= 2)) {
      setPreviewMessage("Ya marcaste dos sujetos. Quita uno para elegir otro.");
      setMotionDraftBox(null);
      return;
    }
    const nextTarget = { t: relativeTime, cx: box.x + box.width / 2, cy: box.y + box.height / 2, width: box.width, height: box.height };
    setMotionFollowTargets((targets) => targetIndex < targets.length
      ? targets.map((target, index) => index === targetIndex ? nextTarget : target)
      : [...targets, nextTarget]);
    setMotionDraftBox(box);
    setObjectSelectMode(false);
    setMarkingSubjectIndex(null);
    markingTime.current = null;
    setPreviewMessage(`Sujeto ${targetIndex + 1} marcado en ${clock(selectionStart + relativeTime)}. Guarda los cambios para conservarlo.`);
    clearCameraPath();
  }

  function startObjectMarking(index: number) {
    const video = sourceVideo.current;
    setMarkingSubjectIndex(index);
    setMotionDraftBox(null);
    if (!video || video.readyState < 2 || video.seeking) {
      setObjectSelectMode(false);
      setPreviewMessage("Espera a que aparezca el fotograma antes de marcar.");
      return;
    }
    video.pause();
    setSourcePaused(true);
    if (video.currentTime < selectionStart || video.currentTime > selectionEnd) {
      video.currentTime = selectionStart;
      setPreviewTime(0);
      setPreviewMessage("El fotograma estaba fuera del recorte. Lo moví al inicio; busca el momento con los controles.");
    } else {
      setPreviewTime(Math.max(0, Math.min(selectionEnd - selectionStart, video.currentTime - selectionStart)));
      setPreviewMessage(`Sujeto ${index + 1} seleccionado. Usa los controles para elegir el fotograma y pausa antes de marcar.`);
    }
    setObjectSelectMode(false);
  }
  function beginObjectMarkingAtCurrentFrame() {
    const video = sourceVideo.current;
    if (markingSubjectIndex === null) return;
    if (!video || video.readyState < 2 || video.seeking) {
      setPreviewMessage("Espera a que aparezca el fotograma antes de marcar.");
      return;
    }
    if (!video.paused) {
      setPreviewMessage("Pausa el video con sus controles antes de dibujar la marca.");
      return;
    }
    if (video.currentTime < selectionStart || video.currentTime > selectionEnd) {
      video.currentTime = selectionStart;
      setPreviewMessage("El fotograma debe estar dentro del recorte. Lo moví al inicio; espera a que aparezca.");
      return;
    }
    markingTime.current = video.currentTime;
    setPreviewTime(Math.max(0, Math.min(selectionEnd - selectionStart, video.currentTime - selectionStart)));
    setMotionDraftBox(null);
    setPreviewMessage("");
    setObjectSelectMode(true);
  }

  function seekSourceVideo(time: number) {
    const video = sourceVideo.current;
    if (!video || video.readyState < 1) return;
    const boundedTime = Math.max(selectionStart, Math.min(selectionEnd, time));
    video.currentTime = boundedTime;
    setPreviewTime(boundedTime - selectionStart);
  }

  function showScrubPreview(time: number) {
    const boundedTime = Math.max(selectionStart, Math.min(selectionEnd, time));
    setScrubPreview({
      time: boundedTime,
      ratio: (boundedTime - selectionStart) / Math.max(0.01, selectionEnd - selectionStart),
    });
  }

  function handleManualTimelinePointerMove(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    showScrubPreview(selectionStart + ratio * (selectionEnd - selectionStart));
  }

  function stepSourceVideo(delta: number) {
    const video = sourceVideo.current;
    if (!video || video.readyState < 1) return;
    video.pause();
    setSourcePaused(true);
    seekSourceVideo(video.currentTime + delta);
  }

  function toggleSourcePlayback() {
    const video = sourceVideo.current;
    if (!video || objectSelectMode || rendering || busy) return;
    if (video.paused) {
      if (video.currentTime >= selectionEnd) video.currentTime = selectionStart;
      void video.play().catch(() => setPreviewMessage("No se pudo reproducir el video en este navegador."));
    } else {
      video.pause();
    }
  }
  function handleSourceTimeUpdate(video: HTMLVideoElement) {
    if (video.currentTime < selectionStart) video.currentTime = selectionStart;
    if (video.currentTime >= selectionEnd) {
      video.currentTime = selectionEnd;
      video.pause();
    }
    setPreviewTime(Math.max(0, Math.min(selectionEnd - selectionStart, video.currentTime - selectionStart)));
  }

  function resetManualMarks() {
    changeManualEdit((current) => ({ ...current, keyframes: [], splitShots: [] }), "clear-manual-marks");
    setManualSplitDraft(emptyManualSplitDraft());
    setManualEditingSplitStart(null);
    setManualCreatingSplit(false);
    setManualMessage("Se quitaron los puntos y divisiones de este recorte.");
  }

  function markManualPoint(event: PointerEvent<HTMLDivElement>) {
    if (rendering || busy || event.button !== 0) return;
    event.preventDefault();
    const video = sourceVideo.current;
    if (!video || video.readyState < 2 || video.seeking) {
      setManualMessage("Espera a que aparezca el fotograma y vuelve a marcar.");
      return;
    }
    if (!video.paused) video.pause();
    const normalized = normalizedPointerPoint(event);
    const point = { cx: normalized.x, cy: normalized.y };
    const time = Math.max(0, Math.min(selectionEnd - selectionStart, video.currentTime - selectionStart));
    setPreviewTime(time);
    if (manualTool === "streamer") {
      // The webcam goes where it is clicked for the stretch the video is in (the whole clip when it never changes place).
      const clipSeconds = selectionEnd - selectionStart;
      changeManualEdit((current) => current.streamer ? setCameraBox(current, clipSeconds, activeCameraSegment(current.streamer, clipSeconds, time), { cx: point.cx, cy: point.cy }).edit : current, "streamer-camera");
      setManualMessage(manualStreamer?.cameraShots?.length
        ? "Cámara del streamer colocada en este tramo. Ajusta su tamaño con el control de abajo."
        : "Cámara del streamer colocada; se mantiene en todo el clip. Si la webcam cambia de lugar más adelante, marca el cambio en «La cámara cambia de lugar».");
      return;
    }
    if (manualTool === "scene") {
      if (streamerSceneIndex === null) {
        setManualMessage("Elige primero una escena de cámara en la lista.");
        return;
      }
      const result = setSceneCenter(manualEdit, streamerSceneIndex, point);
      if (result.problem) {
        setManualMessage(result.problem);
        return;
      }
      changeManualEdit(() => result.edit, "streamer-scene-center");
      setManualMessage("Centro de la escena colocado. Si la persona se mueve, elige un punto que la mantenga dentro del cuadro.");
      return;
    }
    if (manualTool === "camera") {
      const replacing = manualEdit.keyframes.some((keyframe) => Math.abs(keyframe.t - time) <= 0.08);
      if (!replacing && manualEdit.keyframes.length >= MAX_MANUAL_KEYFRAMES) {
        setManualMessage(`Llegaste al límite de ${MAX_MANUAL_KEYFRAMES} puntos de encuadre por clip.`);
        return;
      }
      changeManualEdit((current) => {
        const keyframes = current.keyframes.filter((keyframe) => Math.abs(keyframe.t - time) > 0.08);
        // Moving a point of the game keeps the zoom it was given (streamer edit).
        const replacedZoom = current.keyframes.find((keyframe) => Math.abs(keyframe.t - time) <= 0.08)?.zoom;
        return { ...current, keyframes: [...keyframes, { t: time, ...point, ...(replacedZoom !== undefined ? { zoom: replacedZoom } : {}) }].sort((a, b) => a.t - b.t) };
      }, "set-camera-point");
      setManualMessage(`Encuadre guardado en ${clock(selectionStart + time)}. Añade otro punto cuando quieras cambiar la toma.`);
      return;
    }
    setManualSplitDraft((current) => ({ ...current, [manualSplitSlot]: point }));
    setManualMessage(`Vista ${manualSplitSlot === "top" ? "superior" : "inferior"} marcada en ${clock(selectionStart + time)}.`);
  }

  function setManualSplitStart() {
    const video = sourceVideo.current;
    if (video && !video.paused) video.pause();
    const time = Math.max(0, Math.min(selectionEnd - selectionStart, (video?.currentTime ?? selectionStart + previewTime) - selectionStart));
    setPreviewTime(time);
    if (manualEditingSplitStart === null) setManualCreatingSplit(true);
    setManualSplitDraft((current) => ({ ...current, start: time }));
    setManualMessage(`Inicio de la división marcado en ${clock(selectionStart + time)}. Busca el final y márcalo.`);
  }

  function setManualSplitEnd() {
    const video = sourceVideo.current;
    if (video && !video.paused) video.pause();
    const time = Math.max(0, Math.min(selectionEnd - selectionStart, (video?.currentTime ?? selectionStart + previewTime) - selectionStart));
    setPreviewTime(time);
    if (manualSplitDraft.start === null) {
      setManualMessage("Primero marca el inicio de la división.");
      return;
    }
    if (time - manualSplitDraft.start < 0.25) {
      setManualMessage("La división debe durar al menos 0,25 segundos. Avanza a un momento posterior.");
      return;
    }
    if (!manualSplitDraft.top || !manualSplitDraft.bottom) {
      setManualMessage("Marca qué quieres mostrar arriba y abajo antes de cerrar la división.");
      return;
    }
    if (manualEditingSplitStart === null && manualEdit.splitShots.length >= 20) {
      setManualMessage("Llegaste al límite de 20 divisiones por clip.");
      return;
    }
    const shot = { start: manualSplitDraft.start, end: time, top: manualSplitDraft.top, bottom: manualSplitDraft.bottom };
    const otherShots = manualEdit.splitShots.filter((existing) => existing.start !== manualEditingSplitStart);
    if (otherShots.some((existing) => shot.start < existing.end && shot.end > existing.start)) {
      setManualMessage("Esa división se cruza con otra. Quita o ajusta la división existente.");
      return;
    }
    if (previewSize) {
      const geometryProblem = validateManualSplitAreas(shot.top, shot.bottom, previewSize.width / previewSize.height, manualEdit.format);
      if (geometryProblem) {
        setManualMessage(geometryProblem);
        return;
      }
    }
    changeManualEdit((current) => ({ ...current, splitShots: [...current.splitShots.filter((existing) => existing.start !== manualEditingSplitStart), shot].sort((a, b) => a.start - b.start) }), "save-split");
    const wasEditing = manualEditingSplitStart !== null;
    setManualEditingSplitStart(null);
    setManualCreatingSplit(false);
    setManualSplitDraft(emptyManualSplitDraft());
    setManualSplitSlot("top");
    setManualMessage(`${wasEditing ? "División actualizada" : "Pantalla dividida añadida"}: ${clock(selectionStart + shot.start)}-${clock(selectionStart + shot.end)}.`);
  }

  function saveManualSplitAreas() {
    if (manualEditingSplitStart === null || manualSplitDraft.start === null || manualSplitDraft.end === null || !manualSplitDraft.top || !manualSplitDraft.bottom) {
      setManualMessage("Selecciona una división guardada y marca las dos áreas antes de guardarlas.");
      return;
    }
    if (previewSize) {
      const problem = validateManualSplitAreas(manualSplitDraft.top, manualSplitDraft.bottom, previewSize.width / previewSize.height, manualEdit.format);
      if (problem) {
        setManualMessage(problem);
        return;
      }
    }
    const shot = { start: manualSplitDraft.start, end: manualSplitDraft.end, top: manualSplitDraft.top, bottom: manualSplitDraft.bottom };
    changeManualEdit((current) => ({ ...current, splitShots: [...current.splitShots.filter((existing) => existing.start !== manualEditingSplitStart), shot].sort((a, b) => a.start - b.start) }), "save-split-areas");
    setManualEditingSplitStart(null);
    setManualCreatingSplit(false);
    setManualSplitDraft(emptyManualSplitDraft());
    setManualMessage("Áreas de la división actualizadas. Guarda o renderiza para aplicar el resultado.");
  }

  function removeManualKeyframe(time: number) {
    changeManualEdit((current) => ({ ...current, keyframes: current.keyframes.filter((keyframe) => keyframe.t !== time) }), "remove-camera-point");
  }

  function removeManualSplit(startTime: number) {
    changeManualEdit((current) => ({ ...current, splitShots: current.splitShots.filter((shot) => shot.start !== startTime) }), "remove-split");
    if (manualEditingSplitStart === startTime) {
      setManualEditingSplitStart(null);
      setManualCreatingSplit(false);
      setManualSplitDraft(emptyManualSplitDraft());
    }
  }

  function editManualSplit(shot: ManualSplitShot) {
    sourceVideo.current?.pause();
    setSourcePaused(true);
    setManualTool("split");
    setManualEditingSplitStart(shot.start);
    setManualCreatingSplit(false);
    setManualSplitDraft({ start: shot.start, end: shot.end, top: shot.top, bottom: shot.bottom });
    setManualSplitSlot("top");
    seekSourceVideo(selectionStart + shot.start);
    setManualMessage(`División seleccionada (${clock(selectionStart + shot.start)}–${clock(selectionStart + shot.end)}). Elige una vista para ajustar su área y guarda los cambios de división.`);
  }

  function targetIsVisibleAtCurrentFrame(target: ManualMotionTarget) {
    return Math.abs(target.t - previewTime) <= 0.5;
  }

  function chooseFollowFace(face: FacePreview) {
    const sameFace = followTargets.findIndex((target, index) => index !== selectedFollowIndex
      && Math.abs(target.t - previewTime) <= 0.4
      && Math.hypot(target.cx - face.cx, target.cy - face.cy) < 0.06);
    if (sameFace >= 0) {
      setPreviewMessage(`Esa cara ya está marcada como ${followTargetLabel(layout, sameFace)}. Elige a la otra persona.`);
      return;
    }
    const nextTarget = { t: previewTime, cx: face.cx, cy: face.cy };
    setFollowTargets((targets) => selectedFollowIndex < targets.length
      ? targets.map((target, index) => index === selectedFollowIndex ? nextTarget : target)
      : [...targets, nextTarget]);
    setPreviewMessage(layout === "kick_streamer"
      ? `${followTargetLabel(layout, selectedFollowIndex)} marcado en ${clock(selectionStart + previewTime)}. Guarda o renderiza para aplicar el seguimiento.`
      : `${followTargetLabel(layout, selectedFollowIndex)} marcado en ${clock(selectionStart + previewTime)}. Guarda o renderiza para aplicar el seguimiento.`);
    clearCameraPath();
  }

  async function detectPreviewFaces() {
    setPreviewBusy(true);
    setPreviewMessage("");
    try {
      await persistClip();
      const previewStart = numericStart;
      const duration = numericEnd - numericStart;
      const time = Math.max(0, Math.min(duration, (sourceVideo.current?.currentTime ?? previewStart) - previewStart));
      const response = await fetch(`/api/clips/${clip.id}/tracking-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ time }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.message ?? "No se pudo analizar ese fotograma.");
      setPreviewFaces(payload.faces ?? []);
      setPreviewSize({ width: payload.sourceWidth, height: payload.sourceHeight });
      setPreviewTime(payload.time);
      if (!payload.faces?.length) setPreviewMessage("No se detectaron caras en ese momento. Pausa en otro punto y vuelve a analizar.");
    } catch (caught) {
      setPreviewMessage(caught instanceof Error ? caught.message : "No se pudo analizar ese fotograma.");
    } finally {
      setPreviewBusy(false);
    }
  }

  const sourceUrl = `/api/assets/${assetId}/download?preview=1`;
  const manualOutput = manualOutputSize(manualEdit.format);
  const manualAspect = manualOutput.width / manualOutput.height;
  const hasPreviewDimensions = Boolean(previewSize?.width && previewSize.height);
  const previewAspect = previewSize?.width && previewSize.height ? previewSize.width / previewSize.height : 16 / 9;
  // Streamer layout: the yellow box is the game panel (below the webcam), so it has that panel's shape.
  const manualStreamer = manualEdit.streamer ?? null;
  const streamerShare = manualStreamer ? streamerShareOf(manualStreamer) : null;
  const streamerHeights = streamerPanelHeights(streamerShare ?? undefined);
  const outputPanelLabel = { camera: `1080 × ${streamerHeights.camera}`, game: `1080 × ${streamerHeights.game}` };
  const guideAspect = manualStreamer ? streamerGameAspect(streamerShare ?? undefined) : manualAspect;
  // In a streamer edit the zoom can be set at some points: the box shows the zoom of the moment the video is at.
  const guideZoom = manualStreamer ? manualZoomAt(manualEdit.keyframes, manualEdit.zoom, previewTime) : manualEdit.zoom;
  const guideWidth = Math.min(1, previewAspect >= guideAspect ? guideAspect / previewAspect : 1) / guideZoom;
  const guideHeight = Math.min(1, previewAspect >= guideAspect ? 1 : previewAspect / guideAspect) / guideZoom;
  // The webcam box of the stretch the video is in (it can change place during the clip).
  const streamerCameraBox = manualStreamer ? streamerCameraWindow(streamerCameraAt(manualStreamer, previewTime), previewAspect, streamerShare ?? undefined) : null;
  const streamerSegments = manualStreamer ? streamerCameraSegments(manualStreamer, Math.max(0.01, selectionEnd - selectionStart)) : [];
  const activeStreamerScene = manualStreamer?.scenes?.find((scene) => previewTime >= scene.start && previewTime < scene.end) ?? null;
  const interpolatedCenter = manualCenterAt(manualEdit.keyframes, previewTime);
  const guideCenter = manualTool === "split" ? manualSplitDraft[manualSplitSlot] ?? interpolatedCenter : interpolatedCenter;
  const guideLeft = Math.max(0, Math.min(1 - guideWidth, guideCenter.cx - guideWidth / 2));
  const guideTop = Math.max(0, Math.min(1 - guideHeight, guideCenter.cy - guideHeight / 2));
  const activeSavedSplit = manualCreatingSplit ? null : manualEdit.splitShots.find((shot) => previewTime >= shot.start && previewTime <= shot.end)
    ?? (manualEditingSplitStart === null ? null : manualEdit.splitShots.find((shot) => shot.start === manualEditingSplitStart) ?? null);
  const splitPreviewTop = manualSplitDraft.top ?? activeSavedSplit?.top ?? interpolatedCenter;
  const splitPreviewBottom = manualSplitDraft.bottom ?? activeSavedSplit?.bottom ?? interpolatedCenter;
  const splitPanelHeight = Math.round(manualOutput.height / 2);
  const splitPanelAspect = manualAspect * 2;
  const splitGuideWidth = Math.min(1, previewAspect >= splitPanelAspect ? splitPanelAspect / previewAspect : 1);
  const splitGuideHeight = Math.min(1, previewAspect >= splitPanelAspect ? 1 : previewAspect / splitPanelAspect);
  const splitGuideFor = (center: ManualPoint) => ({
    left: Math.max(0, Math.min(1 - splitGuideWidth, center.cx - splitGuideWidth / 2)),
    top: Math.max(0, Math.min(1 - splitGuideHeight, center.cy - splitGuideHeight / 2)),
  });
  const splitTopGuide = splitGuideFor(splitPreviewTop);
  const splitBottomGuide = splitGuideFor(splitPreviewBottom);
  const splitMaskId = `manual-split-mask-${clip.id}`;
  const splitGeometryIssue = hasPreviewDimensions ? validateManualSplitGeometry(manualEdit, previewAspect) : null;
  const splitGeometryPending = manualEdit.splitShots.length > 0 && !hasPreviewDimensions;
  const manualGeometryBlock = splitGeometryIssue ?? (splitGeometryPending ? "Espera a que el reproductor cargue el tamaño del video para revisar las divisiones antes de guardar o renderizar." : null);
  const cameraMarkerGroups = [...manualEdit.keyframes.reduce((groups, keyframe) => {
    const bucket = Math.floor(keyframe.t);
    groups.set(bucket, (groups.get(bucket) ?? 0) + 1);
    return groups;
  }, new Map<number, number>()).entries()].map(([time, count]) => ({ time, count }));
  const keyframeGroups = groupManualKeyframes(manualEdit.keyframes);

  // The same conditions as the «Guardar cambios» button.
  const canSave = !(busy || rendering || !dirty || objectSelectMode || markingSubjectIndex !== null || Boolean(manualMode && manualGeometryBlock));
  // Keyboard shortcuts (see _clip-editor/editor-shortcuts). Listens again on every render so it always sees the current state.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = shortcutFor({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, target: describeTarget(event.target) }, { canSave, playerOpen: sourcePlayerOpen && !objectSelectMode });
      if (event.key.toLowerCase() === "s" && (event.ctrlKey || event.metaKey) && !event.altKey) event.preventDefault();
      if (!action) return;
      event.preventDefault();
      if (action.type === "save") void save();
      else if (action.type === "toggle-play") toggleSourcePlayback();
      else stepSourceVideo(action.delta);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return <div className="clip-editor-page clip-editor-studio">
    <header className="clip-editor-heading">
      <a className="clip-editor-back" href={`/dashboard/projects/${projectId}#asset-${assetId}`}><span aria-hidden="true">←</span> Volver al proyecto</a>
      <div className="clip-editor-title-block"><h1>{clip.title}</h1></div>
      <span className={`clip-editor-status${rendering ? " is-running" : dirty || renderSettingsChanged ? " is-dirty" : clip.renderState === "failed" ? " is-error" : ""}`}><i />{rendering ? "Renderizando" : dirty ? "Cambios sin guardar" : renderSettingsChanged ? "Ajustes por aplicar" : clip.renderState === "completed" ? "Render listo" : clip.renderState === "failed" ? "Render fallido" : "Listo para editar"}</span>
    </header>

    <div className="clip-editor-workspace">
      <ClipOutputPanel clip={clip} hasVideo={hasVideo} manualMode={manualMode} manualEdit={manualEdit} manualOutput={manualOutput} layout={layout} captionStyle={captionStyle} autoZoom={zoomableLayout(layout) && extras.autoZoom} tightenPauses={layout !== "motion" && layout !== "kick_streamer" && extras.tightenPauses} coldOpen={!movieStoryMode && Boolean(clip.teaser) && extras.coldOpen} markedSubjects={motionFollowTargets.length} settingsPending={dirty || renderSettingsChanged} rendering={rendering} />
      <div className="clip-editor-main">
    <div className="clip-editor-tabs" role="tablist" aria-label="Qué quieres editar" onKeyDown={(event) => {
      const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const at = tabs.indexOf(activeTab);
      const next = tabs[event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (at + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      setRequestedTab(next);
      setTimeout(() => document.getElementById(`editor-tab-${next}`)?.focus(), 0);
    }}>
      {tabs.map((id) => <button key={id} type="button" role="tab" id={`editor-tab-${id}`} tabIndex={activeTab === id ? 0 : -1} aria-selected={activeTab === id} aria-controls="editor-tab-panel" className={activeTab === id ? "is-selected" : ""} onClick={() => setRequestedTab(id)}><TabIcon tab={id} />{TAB_LABELS[id]}</button>)}
    </div>
    <div className="clip-editor-tab-panel" id="editor-tab-panel" role="tabpanel" aria-labelledby={`editor-tab-${activeTab}`}>
    {hasVideo && <section id="editor-trim" className="clip-editor-section">
      <div className="editor-pane" hidden={activeTab !== "trim"}>
      <EditorStepHeading number="01" title="Recorte" description="Ajusta el tramo que aparecerá en el video final." />
      <ClipTimeline src={sourceUrl} start={Number.isFinite(numericStart) ? numericStart : clip.startSeconds} end={Number.isFinite(numericEnd) ? numericEnd : clip.endSeconds} onChange={changeRange} />
      <div className="clip-editor-fields">
        <label>Título<input value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />{clip.titleOptions?.length ? <span className="clip-editor-title-options"><small>Otras ideas:</small>{[clip.title, ...clip.titleOptions].filter((option) => option !== title).map((option) => <button key={option} type="button" className="clip-link" onClick={() => setTitle(option)}>{option}</button>)}</span> : null}</label>
        <label>Inicio (s)<input type="number" step="0.033" min="0" value={start} onChange={(event) => { cancelObjectMarking(); setStart(event.target.value); setFollowTargets([]); setMotionFollowTargets([]); resetManualMarks(); clearCameraPath(); }} /></label>
        <label>Final (s)<input type="number" step="0.033" min="0" value={end} onChange={(event) => { cancelObjectMarking(); setEnd(event.target.value); setFollowTargets([]); setMotionFollowTargets([]); resetManualMarks(); clearCameraPath(); }} /></label>
      <button type="button" className="clip-link" onClick={() => { cancelObjectMarking(); setStart(clip.startSeconds.toFixed(3)); setEnd(clip.endSeconds.toFixed(3)); setTitle(clip.title); setFollowTargets(clip.renderOptions?.followTargets ?? (clip.renderOptions?.followTarget ? [clip.renderOptions.followTarget] : [])); setSelectedFollowIndex(0); setMotionFollowTargets(clip.renderOptions?.motionFollowTargets ?? (clip.renderOptions?.motionFollowTarget ? [clip.renderOptions.motionFollowTarget] : [])); setManualMode(Boolean(clip.renderOptions?.manualEdit)); restoreManualEdit(clip.renderOptions?.manualEdit ?? DEFAULT_MANUAL_EDIT); setManualSplitDraft(emptyManualSplitDraft()); setManualEditingSplitStart(null); setManualCreatingSplit(false); setManualMessage(""); clearCameraPath(); }}>Restablecer valores guardados</button>
      </div>
      </div>
      <div className="editor-pane" id="editor-captions" hidden={activeTab !== "captions"}>
      <div className="clip-editor-controls">
        <CaptionStyleSettings value={kingLeagueMode && captionStyle === "none" ? "clean" : captionStyle} onChange={setCaptionStyle} customization={captionCustomization} onCustomizationChange={setCaptionCustomization} disabled={rendering || busy} allowNone={!kingLeagueMode} />
        <RenderPresetSettings value={renderPreset} onChange={setRenderPreset} disabled={rendering || busy} />
      </div>
      <details className="clip-caption-editor" open>
        <summary>Corregir texto de subtítulos <small>{captionDrafts.length ? `${captionDrafts.length} bloques sincronizados` : "Opcional"}</small></summary>
        <p>Corrige palabras reconocidas. Se conservan los tiempos de cada bloque y la edición se aplica al próximo render.</p>
        {captionDrafts.length
          ? <div className="clip-caption-editor-list">{captionDrafts.map((segment, index) => <label key={`${segment.start}:${segment.end}`}>
              <span>{clock(segment.start)}–{clock(segment.end)}</span>
              <textarea rows={2} maxLength={500} value={segment.text} disabled={rendering || busy} onChange={(event) => setCaptionDrafts((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, text: event.target.value } : item))} />
            </label>)}
            <button type="button" className="clip-link" disabled={rendering || busy || !captionDrafts.length} onClick={() => setCaptionDrafts(captionSegments.map((segment) => ({ ...segment })))}>Restablecer texto original</button>
          </div>
          : <p>No hay segmentos de transcripción con tiempo para editar en este clip.</p>}
      </details>
      </div>
    </section>}

    <section id="editor-camera" className="clip-editor-section">
      {!hasVideo && <div className="editor-pane" id="editor-captions" hidden={activeTab !== "captions"}>
        <div className="clip-editor-controls">
          <CaptionStyleSettings value={kingLeagueMode && captionStyle === "none" ? "clean" : captionStyle} onChange={setCaptionStyle} customization={captionCustomization} onCustomizationChange={setCaptionCustomization} disabled={rendering || busy} allowNone={!kingLeagueMode} />
          <RenderPresetSettings value={renderPreset} onChange={setRenderPreset} disabled={rendering || busy} />
        </div>
      </div>}
      <div className="editor-pane" hidden={activeTab !== "frame"}>
      <EditorStepHeading number={hasVideo ? "02" : "01"} title="Encuadre y cámara" description="Elige el estilo visual y configura el seguimiento." />
      {hasVideo && <div className="clip-editor-mode-switch" role="group" aria-label="Modo de edición del encuadre">
        <button type="button" className={!manualMode ? "is-selected" : ""} aria-pressed={!manualMode} disabled={rendering || busy || objectSelectMode} onClick={() => { setManualMode(false); setManualMessage(""); }}>Automático</button>
        <button type="button" className={manualMode ? "is-selected" : ""} aria-pressed={manualMode} disabled={rendering || busy || pathBusy || objectSelectMode || hookMode || humorMode || kingLeagueMode} onClick={() => void enterManualMode()}>{pathBusy ? "Cargando encuadre…" : "Edición manual"}</button>
      </div>}
      <div className="clip-editor-controls">
        {hasVideo && !manualMode && <label>Modo de encuadre<select value={movieHighlightsMode && layout === "follow" ? "movie_highlights" : movieStoryMode && layout === "follow" ? "movie_story" : kingLeagueMode && layout === "follow" ? "king_league_italy" : hookMode && layout === "follow" ? "hook" : humorMode && layout === "follow" ? "humor" : musicMode && layout === "follow" ? "music" : layout} onChange={(event) => { const selectedMode = event.target.value as Layout | "music" | "hook" | "humor" | "king_league_italy" | "movie_story" | "movie_highlights"; const nextMusicMode = selectedMode === "music"; const nextHookMode = selectedMode === "hook"; const nextHumorMode = selectedMode === "humor"; const nextKingLeagueMode = selectedMode === "king_league_italy"; const turnsStoryOff = selectedMode === "follow" && layout === "follow" && movieStoryMode; const turnsHighlightsOff = selectedMode === "follow" && layout === "follow" && movieHighlightsMode; const nextMovieStoryMode = selectedMode === "movie_story" || (movieStoryMode && !turnsStoryOff && !["music", "hook", "humor", "king_league_italy", "movie_highlights"].includes(selectedMode)); const nextMovieHighlightsMode = selectedMode === "movie_highlights" || (movieHighlightsMode && !turnsHighlightsOff && !["music", "hook", "humor", "king_league_italy", "movie_story"].includes(selectedMode)); const nextLayout: Layout = nextMusicMode || nextHookMode || nextHumorMode || nextKingLeagueMode || selectedMode === "movie_story" || selectedMode === "movie_highlights" ? "follow" : selectedMode; if (nextLayout !== "motion") { cancelObjectMarking(); setMotionPreviewOpen(false); } if (nextLayout === "kick_streamer" || nextMusicMode || nextHookMode || nextKingLeagueMode || selectedMode === "movie_story" || selectedMode === "movie_highlights") { setSelectedFollowIndex(0); setPreviewOpen(false); } if (nextMusicMode) setFollowTargets([]); setMusicMode(nextMusicMode); setHookMode(nextHookMode); setHumorMode(nextHumorMode); setKingLeagueMode(nextKingLeagueMode); setMovieStoryMode(nextMovieStoryMode); setMovieHighlightsMode(nextMovieHighlightsMode); if (nextKingLeagueMode || nextMovieStoryMode) { setManualMode(false); if (captionStyle === "none") setCaptionStyle("clean"); } setLayout(nextLayout); setExtras({ ...extras, busyScene: selectedMode === "movie_highlights" }); clearCameraPath(); }} disabled={rendering || busy || objectSelectMode}>
          <option value="follow">Seguir al hablante</option>
          <option value="music">Música</option>
          <option value="hook">Hook</option>
          <option value="humor">Humor</option>
          <option value="king_league_italy">King League Italy</option>
          {(clip.renderOptions?.storyNarrationAudioKey || clip.renderOptions?.contentMode === "movie_highlights") && <option value={clip.renderOptions?.contentMode === "movie_highlights" ? "movie_highlights" : "movie_story"}>Película</option>}
          <option value="exterior">Cámara exterior</option>
          <option value="kick_streamer">Streamer de Kick</option>
          <option value="motion">Seguir el movimiento</option>
          <option value="crop">Recorte central fijo</option>
          <option value="blur">Cuadro completo con fondo</option>
        </select></label>}
      {hasVideo && !manualMode && layout === "kick_streamer" && <label>Perfil de Streamer de Kick<select value={kickStreamerProfile} onChange={(event) => setKickStreamerProfile(event.target.value as KickStreamerProfile)} disabled={rendering || busy || objectSelectMode}>
          <option value="normal">Normal</option>
          <option value="gtavi">GTAVI</option>
          <option value="charla">Charla y reacciones</option>
        </select></label>}
      {hasVideo && !manualMode && layout === "follow" && musicMode && <p className="tracking-mode-note">Modo Música: sigue al intérprete con cámara suave y sin pantalla dividida.</p>}
      {hasVideo && !manualMode && layout === "follow" && movieHighlightsMode && <p className="tracking-mode-note">Película: mejores escenas; conserva el audio original y no añade narración.</p>}
      {hasVideo && !manualMode && layout === "follow" && hookMode && <p className="tracking-mode-note">Modo Hook: el video superior y el inferior usan seguimiento de hablantes independiente. El inicio de cada panel se elige por separado.</p>}
      {hasVideo && !manualMode && layout === "follow" && hookMode && <HookMediaPicker value={hookPanelSelection} onChange={(selection) => { setHookPanelSelection(selection); if (selection) setHookBottomStartSeconds(selection.startSeconds); }} disabled={rendering || busy} compact hasCurrentMedia={hookPanelAvailable} currentLabel={hookPanelKind === "video" ? "Video inferior guardado" : "Imagen inferior guardada"} />}
      {hasVideo && !manualMode && kingLeagueMode && <p className="tracking-mode-note">King League Italy alterna entre jugada, reacción, hablantes y cámara del streamer según la escena. El logo queda en la esquina con menos elementos importantes. Usa audio italiano original y revisa la elegibilidad antes de publicar.</p>}
      {hasVideo && !manualMode && movieStoryMode && <p className="tracking-mode-note">Película: la voz en español cuenta el resumen de este tramo y aparece subtitulada. El audio original queda de fondo a volumen bajo; puedes cambiar el encuadre y conservar la misma narración.</p>}
      {hasVideo && !manualMode && kingLeagueMode && <KingLeagueLogoPicker image={kingLeagueLogo} onChange={setKingLeagueLogo} existingLogo={kingLeagueLogoAvailable} disabled={rendering || busy} compact />}
      {hasVideo && !manualMode && layout === "follow" && humorMode && <p className="tracking-mode-note">Modo Humor: sigue a la persona con cámara suave y escribe el texto del meme arriba. Para que el texto salga bien, este modo no usa adelanto ni recorte de pausas.</p>}
      {hasVideo && !manualMode && layout === "follow" && !musicMode && !kingLeagueMode && !movieStoryMode && <label>Seguimiento<select value={extras.busyScene ? "scene" : "normal"} onChange={(event) => { setExtras({ ...extras, busyScene: event.target.value === "scene" }); clearCameraPath(); }} disabled={rendering || busy || objectSelectMode}>
          <option value="normal">Normal</option>
          <option value="scene">Escena movida</option>
        </select><small>{extras.busyScene ? "Reduce saltos y cambios de encuadre en videos movidos o con cortes frecuentes." : "Sigue al hablante con el ajuste estándar."}</small></label>}
      </div>
      </div>
      {hasVideo && !manualMode && layout === "follow" && humorMode && <div className="editor-pane" id="editor-meme" hidden={activeTab !== "meme"}><MemePanel clipId={clip.id} clipSeconds={Math.max(1, selectionEnd - selectionStart)} draft={memeDraft} onDraft={setMemeDraft} style={memeStyle} onStyle={setMemeStyle} options={memeOptions} onOptions={setMemeOptions} disabled={rendering || busy} /></div>}
      {hasVideo && <div className="editor-pane" id="editor-viral" hidden={activeTab !== "viral"}><ViralEditPanel value={viralDraft} saved={savedViralEdit} busy={busy} onChange={setViralDraft} onRender={() => void render()} onTryAnother={(next) => { setViralDraft(next); void render({}, next); }} /></div>}
      {hasVideo && !manualMode && !kingLeagueMode && <div className="editor-pane" id="editor-extras" hidden={activeTab !== "extras"}><RenderExtrasPanel extras={extras} onChange={setExtras} layout={layout} hasTeaser={!movieStoryMode && Boolean(clip.teaser)} captions={captionStyle !== "none" || movieStoryMode} disabled={rendering || busy} musicMode={musicMode} hookMode={hookMode} humorMode={humorMode} gtavi={layout === "kick_streamer" && kickStreamerProfile === "gtavi"} /></div>}
      {hasVideo && !humorMode && <div className="editor-pane" hidden={activeTab !== "hook"}><HookPicker clipId={clip.id} clipStart={hookMode ? selectionStart : clip.startSeconds} clipEnd={hookMode ? selectionEnd : clip.endSeconds} teaser={clip.teaser ?? null} currentTime={() => sourceVideo.current?.currentTime ?? null} sourceUrl={sourceUrl} segments={captionSegments} enabled={extras.coldOpen} note={hookNote} disabled={rendering || busy} hookMode={hookMode} bottomVideoUrl={hookMode ? hookVideoUrl : null} bottomVideoFile={hookMode && hookPanelSelection && fileMime(hookPanelSelection.file).startsWith("video/") ? hookPanelSelection.file : null} bottomStartSeconds={hookBottomStartSeconds} onBottomStartChange={(seconds) => { setHookBottomStartSeconds(seconds); setHookPanelSelection((current) => current && fileMime(current.file).startsWith("video/") ? { ...current, startSeconds: seconds } : current); }} onTopStartChange={(seconds) => { const topClipDuration = selectionEnd - selectionStart; if (seconds >= 0 && topClipDuration >= 3) changeRange(seconds, seconds + topClipDuration); }} onSaved={(saved) => {
        router.refresh();
        // A hook that was just saved is meant to be seen: the flash-forward turns on (it also does in manual editing, where the list of improvements is hidden).
        if (saved?.teaser) setExtras((current) => ({ ...current, coldOpen: true }));
        if (saved?.render) void render(saved.teaser ? { coldOpen: true } : {});
      }} /></div>}

      <div className="editor-pane" hidden={activeTab !== "frame"}>
      {hasVideo && !manualMode && (layout === "follow" || layout === "exterior" || layout === "kick_streamer") && <div className="clip-editor-tracking">
        <div className="clip-editor-tracking-heading"><div><b>{musicMode ? "Seguimiento del intérprete" : layout === "kick_streamer" ? "Seguimiento del streamer e invitados" : layout === "exterior" ? "Seguimiento exterior automático" : "Seguimiento de hablantes"}</b><p>{musicMode ? "Mantiene el encuadre estable sobre quien interpreta cuando aparece una persona reconocible. No cambia de foco por golpes de ritmo ni divide la imagen." : layout === "kick_streamer" ? "Si el directo muestra la cámara del streamer en un recuadro sobre el juego, el clip pone la cámara arriba y el juego abajo; si no, sigue al streamer. Marca primero al streamer y, si participa, a un invitado. El streamer sigue siendo el protagonista; la cámara pasa al invitado cuando responde y divide solo las conversaciones sostenidas." : layout === "exterior" ? "Combina voz, labios y continuidad del rostro. La cámara se mueve con suavidad, ignora cambios fugaces y conserva un plano amplio si no puede confirmar al hablante. No divide la pantalla automáticamente." : "Marca a la persona principal y, si hace falta, una segunda. La cámara mantendrá al primero y abrirá el encuadre cuando detecte una respuesta."}</p></div><span className="clip-editor-count">{musicMode ? "Enfoque automático" : `${followTargets.length}/2 personas`}</span></div>
        {!musicMode && <div className="clip-editor-subject-list" aria-live="polite">
          {followTargets.slice(0, 2).map((target, index) => <div key={index} className={"clip-editor-subject-card subject-" + (index + 1)}><span className="clip-editor-subject-number">{index + 1}</span><div><b>{followTargetLabel(layout, index)}</b><small>Fotograma {clock(selectionStart + target.t)} · {JSON.stringify(target) === JSON.stringify(savedFollowTargets[index]) ? "Guardado" : "Pendiente de guardar"}</small></div><button type="button" className="clip-editor-remove" disabled={rendering || busy} onClick={() => { const nextTargets = followTargets.filter((_, targetIndex) => targetIndex !== index); setFollowTargets(nextTargets); setSelectedFollowIndex(Math.min(selectedFollowIndex, Math.max(0, nextTargets.length - 1))); clearCameraPath(); }}>Quitar</button></div>)}
          {!followTargets.length && <p className="clip-editor-empty-subjects">Sin caras marcadas: el encuadre elegirá automáticamente al hablante visible.</p>}
        </div>}
        <button type="button" className="clip-link" disabled={pathBusy || busy || rendering} onClick={() => void analyzeCameraPath(layout === "kick_streamer" ? "kick_streamer" : layout === "exterior" ? "exterior" : "follow")}>{pathBusy ? "Analizando hablantes." : "Previsualizar ruta de cámara"}</button>
        {pathMessage && <p className="clips-message" role="status">{pathMessage}</p>}
        {cameraPath?.key === cameraPathKey(layout === "kick_streamer" ? "kick_streamer" : layout === "exterior" ? "exterior" : "follow") && <CameraPathChart path={cameraPath.value} />}
        {!musicMode && <button type="button" className="clip-link" disabled={rendering} onClick={() => { setPreviewOpen(!previewOpen); setPreviewMessage(""); setPreviewFaces([]); setSelectedFollowIndex(followTargets.length ? Math.min(selectedFollowIndex, followTargets.length - 1) : 0); }}>{previewOpen ? "Cerrar selección de caras" : "Elegir hablantes"}</button>}
        {!musicMode && previewOpen && <div className="tracking-preview">
          <p>{layout === "kick_streamer" ? "Marca al streamer principal primero. Después elige Invitado y marca a esa persona en un fotograma claro." : "Elige Hablante 1 o 2. Pausa en un momento claro, analiza el fotograma y pulsa la cara que quieres asignar."}</p>
          <div className="clip-editor-marking-slots" role="group" aria-label="Seleccionar hablante">
            {[0, 1].map((index) => {
              const target = followTargets[index];
              const isSelected = selectedFollowIndex === index;
              const blocked = index === 1 && !followTargets[0];
              return <button key={index} type="button" className={"asset-action-button clip-editor-slot-button subject-" + (index + 1) + (isSelected ? " is-selected" : "")} disabled={rendering || busy || blocked} onClick={() => setSelectedFollowIndex(index)} aria-pressed={isSelected}><span className="clip-editor-subject-number">{index + 1}</span><span><b>{isSelected ? followTargetLabel(layout, index) + " seleccionado" : "Elegir " + followTargetLabel(layout, index).toLowerCase()}</b><small>{target ? "Cambiar marca · " + clock(selectionStart + target.t) : "Cara por seleccionar"}</small></span></button>;
            })}
          </div>
          <div className="tracking-source" style={previewSize ? { aspectRatio: previewSize.width + " / " + previewSize.height, width: "min(100%, " + Math.min(640, 360 * previewSize.width / previewSize.height) + "px)" } : undefined}>
            <video ref={sourceVideo} src={sourceUrl} controls preload="metadata" playsInline onLoadedMetadata={(event) => setPreviewSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} onTimeUpdate={(event) => handleSourceTimeUpdate(event.currentTarget)} onPlay={() => setSourcePaused(false)} onPause={() => setSourcePaused(true)} />
            {previewFaces.map((face, index) => {
              const visibleTargets = followTargets.slice(0, 2);
              const assignedIndex = visibleTargets.findIndex((target) => Math.abs(target.t - previewTime) <= 0.4 && Math.hypot(target.cx - face.cx, target.cy - face.cy) < 0.06);
              const selectedTarget = visibleTargets[selectedFollowIndex];
              const isSelected = selectedTarget && Math.abs(selectedTarget.t - previewTime) <= 0.4 && Math.hypot(selectedTarget.cx - face.cx, selectedTarget.cy - face.cy) < 0.06;
              return <button key={index} type="button" className={"tracking-face" + (assignedIndex >= 0 ? " subject-" + (assignedIndex + 1) : "") + (isSelected ? " selected" : "")} style={{ left: face.x * 100 + "%", top: face.y * 100 + "%", width: face.width * 100 + "%", height: face.height * 100 + "%" }} onClick={() => chooseFollowFace(face)} aria-label={"Marcar cara " + (index + 1) + " como " + followTargetLabel(layout, selectedFollowIndex)} title={"Marcar como " + followTargetLabel(layout, selectedFollowIndex)} />
            })}
          </div>
          <button type="button" className="asset-action-button" disabled={previewBusy || busy || rendering} onClick={() => void detectPreviewFaces()}>{previewBusy ? "Analizando fotograma." : "Detectar caras en este momento"}</button>
          {previewMessage && <p className="clips-message" role="status">{previewMessage}</p>}
        </div>}
      </div>}

      {hasVideo && !manualMode && layout === "motion" && <div className="clip-editor-tracking">
        <label>Objetivo de cámara<select value={motionTarget} onChange={(event) => { setMotionTarget(event.target.value as MotionTarget); clearCameraPath(); }} disabled={rendering || busy || objectSelectMode}>
          <option value="auto">Detectar deporte y jugada</option><option value="ball">Balón de fútbol</option><option value="action">Acción principal</option>
        </select></label>
        <div className="clip-editor-tracking-heading"><div><b>Seguimiento manual</b><p>{motionFollowTargets.length ? "Los sujetos marcados tienen prioridad sobre el seguimiento automático." : motionTarget === "ball" ? "Intenta seguir el balón en fútbol; en otros deportes sigue la jugada principal." : motionTarget === "action" ? "Sigue el grupo o deportista más activo y evita saltar por movimiento aislado." : "Reconoce el deporte con el título y la transcripción; en fútbol también busca el balón."}</p></div><span className="clip-editor-count">{motionFollowTargets.length}/2 sujetos</span></div>
        {clip.renderOptions?.motionObjective && <p className="tracking-mode-note">Objetivo identificado en el último render: {clip.renderOptions.motionObjective}</p>}
        <div className="clip-editor-subject-list" aria-live="polite">
          {motionFollowTargets.map((target, index) => <div key={`${target.t}:${target.cx}:${target.cy}`} className={`clip-editor-subject-card subject-${index + 1}`}><span className="clip-editor-subject-number">{index + 1}</span><div><b>Sujeto {index + 1}</b><small>Fotograma {clock(selectionStart + target.t)} · {JSON.stringify(target) === JSON.stringify(savedMotionTargets[index]) ? "Guardado" : "Pendiente de guardar"}</small></div><button type="button" className="clip-editor-remove" disabled={rendering || objectSelectMode} onClick={() => { setMotionFollowTargets((targets) => targets.filter((_, targetIndex) => targetIndex !== index)); setMotionDraftBox(null); clearCameraPath(); }}>Quitar</button></div>)}
          {!motionFollowTargets.length && <p className="clip-editor-empty-subjects">Aún no hay sujetos marcados. El seguimiento automático se usará hasta que añadas alguno.</p>}
        </div>
        <button type="button" className="asset-action-button clip-editor-mark-button" disabled={rendering || objectSelectMode} onClick={() => { if (motionPreviewOpen) cancelObjectMarking(); setMotionPreviewOpen(!motionPreviewOpen); setMotionDraftBox(null); setPreviewMessage(""); }}>{motionPreviewOpen ? "Cerrar área de marcado" : "Editar sujetos"}</button>
        {motionPreviewOpen && <div className="tracking-preview">
          <div className="clip-editor-marking-instructions"><b>Cómo marcar</b><ol><li>Elige Sujeto 1 o Sujeto 2.</li><li>Usa la barra recortada debajo del video para buscar el momento; puedes reproducir y pausar.</li><li>Pulsa «Marcar en este fotograma» y dibuja un recuadro alrededor del sujeto.</li></ol><small>La barra solo recorre el tramo seleccionado. Para salir del dibujo y buscar otro momento, pulsa «Cambiar fotograma».</small></div>
          <div className="clip-editor-marking-slots" role="group" aria-label="Seleccionar sujeto para marcar">
            {[0, 1].map((index) => {
              const target = motionFollowTargets[index];
              const isMarking = objectSelectMode && markingSubjectIndex === index;
              const isSelected = markingSubjectIndex === index;
              const blocked = !target && index === 1 && !motionFollowTargets[0];
              return <button key={index} type="button" className={`asset-action-button clip-editor-slot-button subject-${index + 1}${isMarking ? " is-marking" : ""}${isSelected ? " is-selected" : ""}`} disabled={rendering || busy || blocked || objectSelectMode} onClick={() => startObjectMarking(index)} aria-pressed={isSelected}><span className="clip-editor-subject-number">{index + 1}</span><span><b>{isMarking ? `Marcando sujeto ${index + 1}` : isSelected ? `Sujeto ${index + 1} seleccionado` : target ? `Reemplazar sujeto ${index + 1}` : `Marcar sujeto ${index + 1}`}</b><small>{target ? `Fotograma ${clock(selectionStart + target.t)}` : "Opcional"}</small></span></button>;

            })}
          </div>
          {markingSubjectIndex !== null && <div className="clip-editor-marking-active" role="status"><span>{objectSelectMode ? `Marca el sujeto ${markingSubjectIndex + 1} en ${clock(selectionStart + previewTime)}.` : `Sujeto ${markingSubjectIndex + 1} seleccionado · fotograma ${clock(selectionStart + previewTime)} · ${sourcePaused ? "pausado" : "en reproducción"}.`}</span><div>{objectSelectMode ? <button type="button" className="asset-action-button" onClick={returnToFrameChoice}>Cambiar fotograma</button> : <button type="button" className="asset-action-button" disabled={!sourcePaused || busy || rendering} onClick={beginObjectMarkingAtCurrentFrame}>Marcar en este fotograma</button>}<button type="button" className="clip-link" onClick={cancelObjectMarking}>Cancelar marcado</button></div></div>}
          <div className="tracking-source" style={previewSize ? { aspectRatio: `${previewSize.width} / ${previewSize.height}`, width: `min(100%, ${Math.min(640, 360 * previewSize.width / previewSize.height)}px)` } : undefined}>
            <video ref={sourceVideo} src={sourceUrl} controls={false} preload="metadata" playsInline onLoadedMetadata={(event) => setPreviewSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} onTimeUpdate={(event) => handleSourceTimeUpdate(event.currentTarget)} onPlay={() => setSourcePaused(false)} onPause={() => setSourcePaused(true)} />
            {objectSelectMode && <div className="tracking-object-capture" onPointerDown={beginObjectSelection} onPointerMove={updateObjectSelection} onPointerUp={finishObjectSelection} onPointerCancel={() => { objectDragStart.current = null; setMotionDraftBox(null); }}>
              {motionFollowTargets.map((target, index) => targetIsVisibleAtCurrentFrame(target) && <div key={`${target.t}:${target.cx}:${target.cy}`} className={`tracking-object-box subject-${index + 1}`} style={{ left: `${(target.cx - target.width / 2) * 100}%`, top: `${(target.cy - target.height / 2) * 100}%`, width: `${target.width * 100}%`, height: `${target.height * 100}%` }}><span>Sujeto {index + 1}</span></div>)}
              {motionDraftBox
                ? <div className="tracking-object-box draft" style={{ left: `${motionDraftBox.x * 100}%`, top: `${motionDraftBox.y * 100}%`, width: `${motionDraftBox.width * 100}%`, height: `${motionDraftBox.height * 100}%` }} />
                : <span className="tracking-object-hint">Arrastra para marcar el sujeto {markingSubjectIndex === null ? motionFollowTargets.length + 1 : markingSubjectIndex + 1}</span>}
            </div>}
            {!objectSelectMode && motionFollowTargets.map((target, index) => targetIsVisibleAtCurrentFrame(target) && <div key={`${target.t}:${target.cx}:${target.cy}`} className={`tracking-object-box subject-${index + 1}`} style={{ left: `${(target.cx - target.width / 2) * 100}%`, top: `${(target.cy - target.height / 2) * 100}%`, width: `${target.width * 100}%`, height: `${target.height * 100}%` }}><span>Sujeto {index + 1}</span></div>)}
          </div>
          {!objectSelectMode && <div className="clip-editor-segment-controls" role="group" aria-label="Controles del tramo seleccionado">
            <div className="clip-editor-segment-controls-top">
              <button type="button" className="asset-action-button" onClick={toggleSourcePlayback}>{sourcePaused ? "Reproducir" : "Pausar"}</button>
              <span>Momento: <b>{preciseClock(selectionStart + previewTime)}</b> / {preciseClock(selectionEnd)}</span>
            </div>
            <input type="range" min={selectionStart} max={selectionEnd} step="0.01" value={Math.max(selectionStart, Math.min(selectionEnd, selectionStart + previewTime))} onChange={(event) => seekSourceVideo(Number(event.target.value))} aria-label="Elegir fotograma dentro del tramo seleccionado" />
            <div className="clip-editor-segment-controls-bottom">
              <button type="button" className="clip-link" disabled={selectionStart + previewTime <= selectionStart} onClick={() => stepSourceVideo(-0.04)}>− 0,04 s</button>
              <span>Solo desde {clock(selectionStart)} hasta {clock(selectionEnd)}</span>
              <button type="button" className="clip-link" disabled={selectionStart + previewTime >= selectionEnd} onClick={() => stepSourceVideo(0.04)}>+ 0,04 s</button>
            </div>
          </div>}
          {objectSelectMode
            ? null
            : <p className="clip-editor-frame-status" aria-live="polite">Fotograma actual: {clock(selectionStart + previewTime)}{sourcePaused ? " · Pausado" : " · En reproducción"}</p>}
          {previewMessage && <p className="clips-message" role="status">{previewMessage}</p>}
        </div>}
        <button type="button" className="clip-link" disabled={pathBusy || busy || rendering || objectSelectMode} onClick={() => void analyzeCameraPath("motion")}>{pathBusy ? "Analizando movimiento…" : "Previsualizar ruta de cámara"}</button>
        {pathMessage && <p className="clips-message" role="status">{pathMessage}</p>}
        {cameraPath?.key === cameraPathKey("motion") && <CameraPathChart path={cameraPath.value} />}
      </div>}

      {hasVideo && manualMode && <div className="clip-editor-tracking clip-editor-manual">
        <div className="clip-editor-tracking-heading"><div><b>Edición manual</b><p>Elige el formato, pausa en cada cambio de toma y pulsa sobre la persona o la acción para colocar el encuadre.</p></div><span className="clip-editor-count">{manualStreamer ? `${manualEdit.keyframes.length} puntos del juego · cámara arriba` : `${manualEdit.keyframes.length} puntos · ${manualEdit.splitShots.length} divisiones`}</span></div>
        <div className="clip-editor-manual-history" role="group" aria-label="Historial de cambios manuales">
          <button type="button" className="clip-link" disabled={rendering || busy || !manualHistoryState.canUndo} onClick={undoManualEdit} title="Deshacer (Ctrl+Z)">↶ Deshacer</button>
          <button type="button" className="clip-link" disabled={rendering || busy || !manualHistoryState.canRedo} onClick={redoManualEdit} title="Rehacer (Ctrl+Shift+Z)">↷ Rehacer</button>
          <small>Hasta 40 cambios · Ctrl+Z / Ctrl+Shift+Z</small>
        </div>
        {layout === "kick_streamer" && <label className="clip-editor-streamer-toggle"><input type="checkbox" checked={Boolean(manualStreamer)} disabled={rendering || busy || pathBusy} onChange={(event) => void setManualStreamerLayout(event.target.checked)} /><span><b>Cámara del streamer arriba y juego abajo</b><small>Un recuadro sobre la webcam (arriba en el clip) y otro sobre el juego (abajo).</small></span></label>}
        <div className="clip-editor-manual-options">
          {manualStreamer ? <p className="clip-editor-streamer-format">Formato <b>Vertical · 9:16</b><small>Cámara arriba ({outputPanelLabel.camera}) y juego abajo ({outputPanelLabel.game}).</small></p> : <label>Formato<select value={manualEdit.format} disabled={rendering || busy} onChange={(event) => changeManualEdit((current) => ({ ...current, format: event.target.value as ManualEditSettings["format"] }), "format")}>
            <option value="portrait">Vertical · 9:16</option><option value="square">Cuadrado · 1:1</option><option value="landscape">Horizontal · 16:9</option>
          </select></label>}
          <label className="clip-editor-zoom">{manualStreamer ? "Acercamiento del juego" : "Acercamiento general"} <b>{manualEdit.zoom.toFixed(1)}×</b><small>{manualStreamer ? "Se aplica a la toma del juego." : "Se aplica a todos los puntos de cámara."}</small><input type="range" min="1" max="2" step="0.1" value={manualEdit.zoom} disabled={rendering || busy} onChange={(event) => changeManualEdit((current) => ({ ...current, zoom: Number(event.target.value) }), "zoom", true)} /></label>
        </div>
        <div className="clip-editor-mode-switch" role="group" aria-label="Herramienta de edición manual">
          {manualStreamer ? <>
            <button type="button" className={manualTool === "camera" ? "is-selected" : ""} aria-pressed={manualTool === "camera"} disabled={rendering || busy} onClick={() => { setManualTool("camera"); setManualMessage("Pausa en un momento y pulsa sobre el juego para mover la toma de abajo."); }}>Juego</button>
            <button type="button" className={manualTool === "streamer" ? "is-selected" : ""} aria-pressed={manualTool === "streamer"} disabled={rendering || busy} onClick={() => { setManualTool("streamer"); setManualMessage("Pulsa sobre la webcam del streamer para colocar el recuadro turquesa."); }}>Cámara del streamer</button>
          </> : <>
          <button type="button" className={manualTool === "camera" ? "is-selected" : ""} aria-pressed={manualTool === "camera"} disabled={rendering || busy} onClick={() => { setManualTool("camera"); setManualMessage("Pausa en un momento y pulsa sobre el sujeto para guardar ese encuadre."); }}>Toma</button>
          <button type="button" className={manualTool === "split" ? "is-selected" : ""} aria-pressed={manualTool === "split"} disabled={rendering || busy} onClick={() => { setManualTool("split"); setManualMessage(manualEditingSplitStart !== null ? "Ajusta las dos áreas y guarda la división seleccionada." : "Elige una división guardada o crea una nueva."); }}>Dividir pantalla</button>
          </>}
        </div>
        {manualStreamer && manualTool === "streamer" && <label className="clip-editor-zoom clip-editor-streamer-size">Tamaño de la cámara del streamer <b>{Math.round(streamerCameraAt(manualStreamer, previewTime).height * 100)}% del alto</b><small>Más pequeño = la webcam se ve más cerca.{streamerSegments.length > 1 ? " Cambia solo el tramo en el que está el video." : ""}</small><input type="range" min="0.1" max="1" step="0.02" value={streamerCameraAt(manualStreamer, previewTime).height} disabled={rendering || busy} onChange={(event) => { const height = Number(event.target.value); const clipSeconds = selectionEnd - selectionStart; changeManualEdit((current) => current.streamer ? setCameraBox(current, clipSeconds, activeCameraSegment(current.streamer, clipSeconds, previewTime), { height }).edit : current, "streamer-camera-size", true); }} /></label>}
        {manualStreamer && <StreamerTools edit={manualEdit} duration={Math.max(0.01, selectionEnd - selectionStart)} time={previewTime} startAt={selectionStart} disabled={rendering || busy} tool={manualTool} onTool={setManualTool} onEdit={(change, tag, coalesce) => changeManualEdit(change, tag, coalesce)} onMessage={setManualMessage} onSeek={(seconds) => seekSourceVideo(selectionStart + seconds)} sceneIndex={streamerSceneIndex} onSceneIndex={setStreamerSceneIndex} gameCenter={interpolatedCenter} />}
        {manualTool === "split" && <div className="clip-editor-manual-split-tools">
          <div className="clip-editor-split-tool-heading"><span>{manualEditingSplitStart !== null ? "Ajustando división guardada" : activeSavedSplit ? "División de este momento" : "Nueva división"}</span><div>{activeSavedSplit && manualEditingSplitStart === null && <button type="button" className="clip-link" disabled={rendering || busy} onClick={() => editManualSplit(activeSavedSplit)}>Editar esta división</button>}<button type="button" className="clip-link" disabled={rendering || busy} onClick={() => { setManualEditingSplitStart(null); setManualCreatingSplit(true); setManualSplitDraft(emptyManualSplitDraft()); setManualMessage("Marca las vistas superior e inferior, y después define inicio y final."); }}>Nueva división</button></div></div>
          <div className="clip-editor-marking-slots" role="group" aria-label="Elegir panel de la división">
            <button type="button" className={"clip-editor-slot-button subject-1" + (manualSplitSlot === "top" ? " is-selected" : "")} aria-pressed={manualSplitSlot === "top"} disabled={rendering || busy} onClick={() => setManualSplitSlot("top")}><span className="clip-editor-subject-number">↑</span><span><b>Vista superior</b><small>{manualSplitDraft.top || activeSavedSplit?.top ? "Área definida · amarillo" : "Pulsa la imagen para elegir"}</small></span></button>
            <button type="button" className={"clip-editor-slot-button subject-2" + (manualSplitSlot === "bottom" ? " is-selected" : "")} aria-pressed={manualSplitSlot === "bottom"} disabled={rendering || busy} onClick={() => setManualSplitSlot("bottom")}><span className="clip-editor-subject-number">↓</span><span><b>Vista inferior</b><small>{manualSplitDraft.bottom || activeSavedSplit?.bottom ? "Área definida · turquesa" : "Pulsa la imagen para elegir"}</small></span></button>
          </div>
          <div className="clip-editor-manual-split-actions">
            <button type="button" className="clip-link" disabled={rendering || busy} onClick={setManualSplitStart}>{manualEditingSplitStart !== null ? "Cambiar inicio aquí" : "Marcar inicio aquí"}{manualSplitDraft.start !== null ? " · " + clock(selectionStart + manualSplitDraft.start) : ""}</button>
            <button type="button" className="asset-action-button" disabled={rendering || busy} onClick={setManualSplitEnd}>{manualEditingSplitStart !== null ? "Cambiar final y guardar" : "Marcar final aquí"}</button>
            {manualEditingSplitStart !== null && <button type="button" className="clip-link" disabled={rendering || busy} onClick={saveManualSplitAreas}>Guardar solo las áreas</button>}
          </div>
        </div>}
        {manualStreamer && manualTool === "streamer" ? <div className="clip-editor-marking-instructions"><b>Cómo colocar la cámara del streamer</b>
          <ol><li>Pulsa sobre la webcam del streamer en la imagen: el recuadro turquesa se centra ahí.</li><li>Ajusta el tamaño hasta que la webcam quede completa dentro del recuadro.</li><li>Esa zona se muestra arriba durante todo el clip; el juego va debajo.</li></ol>
        </div> : <div className="clip-editor-marking-instructions"><b>{manualStreamer && manualTool === "camera" ? "Cómo mover la toma del juego" : manualTool === "camera" ? "Cómo dirigir la toma" : manualEditingSplitStart !== null ? "Cómo ajustar una división" : "Cómo crear una división"}</b>
          {manualStreamer && manualTool === "camera"
            ? <ol><li>Pausa en el momento que quieres ajustar.</li><li>Pulsa sobre la acción del juego: el recuadro amarillo (lo que va abajo) se centra ahí.</li><li>Repite cuando la acción se mueva; la toma pasa suavemente entre tus marcas.</li></ol>
            : manualTool === "camera"
            ? <ol><li>Reproduce o mueve la línea de tiempo hasta el momento que quieres ajustar.</li><li>Pausa y pulsa sobre el sujeto en la imagen.</li><li>Repite en cada cambio importante; la cámara se moverá suavemente entre tus marcas.</li></ol>
            : manualEditingSplitStart !== null
              ? <ol><li>Elige la vista que quieras corregir y pulsa sobre su sujeto en el fotograma.</li><li>Usa «Guardar solo las áreas» para conservar el tramo, o cambia inicio y final si también quieres ajustar su duración.</li><li>Pulsa «Guardar y aplicar» al pie para guardar el cambio y renderizar el clip.</li></ol>
              : <ol><li>Elige la vista superior y pulsa sobre el primer sujeto; repite para la inferior.</li><li>Busca el momento donde empieza la división y márcalo.</li><li>Avanza hasta el final y pulsa «Marcar final aquí».</li></ol>}
        </div>}
        <div className={manualTool === "split" || manualStreamer ? "clip-editor-manual-source-row" : undefined}>
          <div className={"tracking-source clip-editor-manual-source" + (manualTool === "split" ? " is-split-tool" : " is-camera-tool")} style={previewSize ? { aspectRatio: previewSize.width + " / " + previewSize.height, width: "min(100%, " + Math.min(640, 360 * previewSize.width / previewSize.height) + "px)" } : undefined} onPointerDown={markManualPoint}>
            <video ref={sourceVideo} src={sourceUrl} controls={false} preload="metadata" playsInline onLoadedMetadata={(event) => setPreviewSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })} onTimeUpdate={(event) => handleSourceTimeUpdate(event.currentTarget)} onPlay={() => setSourcePaused(false)} onPause={() => setSourcePaused(true)} />
            {(manualTool === "camera" || manualStreamer) && <div className={"clip-editor-manual-crop-guide" + (manualStreamer ? " is-game" : "") + (manualStreamer && manualTool !== "camera" ? " is-inactive" : "")} style={{ left: String(guideLeft * 100) + "%", top: String(guideTop * 100) + "%", width: String(guideWidth * 100) + "%", height: String(guideHeight * 100) + "%" }}><span>{manualStreamer ? "Juego · abajo" : `Encuadre ${manualEdit.format === "portrait" ? "9:16" : manualEdit.format === "square" ? "1:1" : "16:9"}`}</span></div>}
            {streamerCameraBox && <div className={"clip-editor-streamer-camera-guide" + (manualTool === "streamer" ? "" : " is-inactive")} style={{ left: String(streamerCameraBox.left * 100) + "%", top: String(streamerCameraBox.top * 100) + "%", width: String(streamerCameraBox.width * 100) + "%", height: String(streamerCameraBox.height * 100) + "%" }}><span>Cámara del streamer · arriba</span></div>}
            {manualTool === "split" && <>
              <svg className="clip-editor-manual-split-guides" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">
                <defs><mask id={splitMaskId}><rect width="1000" height="1000" fill="white" />
                  <rect x={splitTopGuide.left * 1000} y={splitTopGuide.top * 1000} width={splitGuideWidth * 1000} height={splitGuideHeight * 1000} fill="black" />
                  <rect x={splitBottomGuide.left * 1000} y={splitBottomGuide.top * 1000} width={splitGuideWidth * 1000} height={splitGuideHeight * 1000} fill="black" />
                </mask></defs>
                <rect width="1000" height="1000" fill="rgba(7, 10, 9, .62)" mask={`url(#${splitMaskId})`} />
                <rect className="is-top" x={splitTopGuide.left * 1000} y={splitTopGuide.top * 1000} width={splitGuideWidth * 1000} height={splitGuideHeight * 1000} />
                <rect className="is-bottom" x={splitBottomGuide.left * 1000} y={splitBottomGuide.top * 1000} width={splitGuideWidth * 1000} height={splitGuideHeight * 1000} />
              </svg>
              <span className="clip-editor-manual-split-label is-top" style={{ left: `${splitTopGuide.left * 100}%`, top: `${splitTopGuide.top * 100}%` }}>Superior · {manualOutput.width} × {splitPanelHeight}</span>
              <span className="clip-editor-manual-split-label is-bottom" style={{ left: `${splitBottomGuide.left * 100}%`, top: `${splitBottomGuide.top * 100}%` }}>Inferior · {manualOutput.width} × {splitPanelHeight}</span>
            </>}
            {manualStreamer && manualTool === "scene" && streamerSceneIndex !== null && manualStreamer.scenes?.[streamerSceneIndex]?.cx !== undefined && <span className="clip-editor-manual-target subject-2" style={{ left: String((manualStreamer.scenes[streamerSceneIndex].cx ?? 0.5) * 100) + "%", top: String((manualStreamer.scenes[streamerSceneIndex].cy ?? 0.5) * 100) + "%" }}>Centro de la escena</span>}
            {manualTool === "split" && manualSplitDraft.top && <span className="clip-editor-manual-target subject-1" style={{ left: String(manualSplitDraft.top.cx * 100) + "%", top: String(manualSplitDraft.top.cy * 100) + "%" }}>Arriba</span>}
            {manualTool === "split" && manualSplitDraft.bottom && <span className="clip-editor-manual-target subject-2" style={{ left: String(manualSplitDraft.bottom.cx * 100) + "%", top: String(manualSplitDraft.bottom.cy * 100) + "%" }}>Abajo</span>}
            <span className="clip-editor-manual-click-hint">{manualTool === "scene" ? "Pulsa sobre el streamer para centrar la escena" : manualTool === "streamer" ? "Pulsa sobre la webcam del streamer" : manualStreamer ? "Pulsa sobre el juego para mover la toma de abajo" : manualTool === "camera" ? "Pulsa sobre el sujeto para fijar la toma" : "Pulsa para marcar la vista " + (manualSplitSlot === "top" ? "superior" : "inferior")}</span>
          </div>
          {manualStreamer && streamerCameraBox && <div className="clip-editor-split-preview" aria-label={`Vista previa: cámara del streamer arriba (${outputPanelLabel.camera}) y juego abajo (${outputPanelLabel.game})`}>
            {activeStreamerScene ? <div className="clip-editor-split-preview-frame" style={{ aspectRatio: "1080 / 1920", width: "min(100%, 220px)" }}>
              <div className="clip-editor-split-preview-panel subject-1 is-active" style={{ flex: "1 1 auto" }}>
                <WindowPreview src={sourceUrl} time={selectionStart + previewTime} window={manualCropWindow(activeStreamerScene.mode === "camera" ? { cx: activeStreamerScene.cx ?? streamerCameraAt(manualStreamer, previewTime).cx, cy: activeStreamerScene.cy ?? streamerCameraAt(manualStreamer, previewTime).cy } : interpolatedCenter, previewAspect, 1080 / 1920)} />
                <span>{activeStreamerScene.mode === "camera" ? "Solo cámara" : "Solo juego"} · pantalla completa</span>
              </div>
            </div> : <div className="clip-editor-split-preview-frame" style={{ aspectRatio: "1080 / 1920", width: "min(100%, 220px)" }}>
              <div className={"clip-editor-split-preview-panel subject-2" + (manualTool === "streamer" ? " is-active" : "")} style={{ flex: `0 0 ${(streamerHeights.camera / 1920) * 100}%` }}>
                <WindowPreview src={sourceUrl} time={selectionStart + previewTime} window={streamerCameraBox} />
                <span>Cámara del streamer · {outputPanelLabel.camera}</span>
              </div>
              <div className={"clip-editor-split-preview-panel subject-1" + (manualTool === "camera" ? " is-active" : "")} style={{ flex: "1 1 auto" }}>
                <WindowPreview src={sourceUrl} time={selectionStart + previewTime} window={{ left: guideLeft, top: guideTop, width: guideWidth, height: guideHeight }} />
                <span>Juego · {outputPanelLabel.game}</span>
              </div>
            </div>}
            <small>Así quedará el clip · 1080 × 1920</small>
          </div>}
          {manualTool === "split" && <div className="clip-editor-split-preview" aria-label={`Vista previa dividida: salida ${manualOutput.width} por ${manualOutput.height}; cada panel ${manualOutput.width} por ${splitPanelHeight}`}>
            <div className="clip-editor-split-preview-frame" style={{ aspectRatio: `${manualOutput.width} / ${manualOutput.height}`, width: `min(100%, ${Math.min(220, 220 * manualOutput.width / manualOutput.height)}px)` }}>
              <div className={"clip-editor-split-preview-panel subject-1" + (manualSplitSlot === "top" ? " is-active" : "")}>
                <PreviewVideo src={sourceUrl} time={selectionStart + previewTime} objectPosition={cropObjectPosition(splitPreviewTop, previewAspect, splitPanelAspect)} />
                <span>Superior · {manualOutput.width} × {splitPanelHeight}</span>
              </div>
              <div className={"clip-editor-split-preview-panel subject-2" + (manualSplitSlot === "bottom" ? " is-active" : "")}>
                <PreviewVideo src={sourceUrl} time={selectionStart + previewTime} objectPosition={cropObjectPosition(splitPreviewBottom, previewAspect, splitPanelAspect)} />
                <span>Inferior · {manualOutput.width} × {splitPanelHeight}</span>
              </div>
            </div>
            <small>Así quedará la división · salida {manualOutput.width} × {manualOutput.height}</small>
          </div>}
        </div>
        <div className="clip-editor-segment-controls" role="group" aria-label="Controles de reproducción para edición manual">
          <div className="clip-editor-segment-controls-top"><button type="button" className="asset-action-button" disabled={rendering || busy} onClick={toggleSourcePlayback}>{sourcePaused ? "Reproducir" : "Pausar"}</button><span>Momento: <b>{preciseClock(selectionStart + previewTime)}</b> / {preciseClock(selectionEnd)}</span></div>
          <div className="clip-editor-manual-timeline" onPointerMove={handleManualTimelinePointerMove} onPointerLeave={() => setScrubPreview(null)}>
            {scrubPreview && <div className={"clip-editor-scrub-preview" + (scrubPreview.ratio < 0.15 ? " align-start" : scrubPreview.ratio > 0.85 ? " align-end" : "")} style={{ left: `${scrubPreview.ratio * 100}%` }}>
              <PreviewVideo src={sourceUrl} time={scrubPreview.time} className="clip-editor-scrub-preview-video" />
              <span>{preciseClock(scrubPreview.time)}</span>
            </div>}
            <input type="range" min={selectionStart} max={selectionEnd} step="0.01" value={Math.max(selectionStart, Math.min(selectionEnd, selectionStart + previewTime))} disabled={rendering || busy} onFocus={() => showScrubPreview(selectionStart + previewTime)} onBlur={() => setScrubPreview(null)} onChange={(event) => { const time = Number(event.target.value); seekSourceVideo(time); showScrubPreview(time); }} aria-label="Elegir momento de la toma manual" />
            <div className="clip-editor-manual-timeline-markers" aria-hidden="true">
              {cameraMarkerGroups.map(({ time, count }) => <i key={"camera-" + time} className="is-camera" title={`${count} punto${count === 1 ? "" : "s"} de cámara`} style={{ left: String((time / Math.max(0.01, selectionEnd - selectionStart)) * 100) + "%", height: `${Math.min(29, 12 + count * 3)}px`, opacity: String(Math.min(1, 0.65 + count * 0.08)) }} />)}
              {manualStreamer?.cameraShots?.map((shot) => <i key={`camera-change-${shot.start}`} className="is-camera-change" title="La cámara cambia de lugar" style={{ left: String((shot.start / Math.max(0.01, selectionEnd - selectionStart)) * 100) + "%" }} />)}
              {manualStreamer?.scenes?.map((scene) => <span key={`scene-${scene.start}`} className={"is-scene-range" + (scene.mode === "camera" ? " is-camera" : "")} title={scene.mode === "camera" ? "Solo cámara" : "Solo juego"} style={{ left: `${scene.start / Math.max(0.01, selectionEnd - selectionStart) * 100}%`, width: `${(scene.end - scene.start) / Math.max(0.01, selectionEnd - selectionStart) * 100}%` }} />)}
              {manualEdit.splitShots.map((shot) => <span key={`split-range-${shot.start}`} className={"is-split-range" + (manualEditingSplitStart === shot.start ? " is-selected" : "")} style={{ left: `${shot.start / Math.max(0.01, selectionEnd - selectionStart) * 100}%`, width: `${(shot.end - shot.start) / Math.max(0.01, selectionEnd - selectionStart) * 100}%` }} />)}
              {manualEdit.splitShots.flatMap((shot) => [shot.start, shot.end].map((time, index) => <i key={"split-" + shot.start + "-" + index} className="is-split" style={{ left: String((time / Math.max(0.01, selectionEnd - selectionStart)) * 100) + "%" }} />))}
              {manualSplitDraft.start !== null && <i className="is-pending" style={{ left: String((manualSplitDraft.start / Math.max(0.01, selectionEnd - selectionStart)) * 100) + "%" }} />}
            </div>
          </div>
          <div className="clip-editor-segment-controls-bottom"><button type="button" className="clip-link" disabled={selectionStart + previewTime <= selectionStart} onClick={() => stepSourceVideo(-0.04)}>− 0,04 s</button><span>Amarillo: toma · turquesa: división</span><button type="button" className="clip-link" disabled={selectionStart + previewTime >= selectionEnd} onClick={() => stepSourceVideo(0.04)}>+ 0,04 s</button></div>
        </div>
        {manualGeometryBlock && <div className="clip-editor-render-note" role="alert"><b>{splitGeometryPending ? "Comprobando las áreas de las divisiones…" : "Hay una división que repite casi el mismo encuadre en ambos paneles."}</b><br />{manualGeometryBlock}{splitGeometryIssue ? " Selecciona esa división en la lista, ajusta la vista superior o inferior y pulsa «Guardar solo las áreas»." : ""}</div>}
        {manualEdit.keyframes.length > 0 && <details className="clip-editor-manual-keyframes">
          <summary>Ruta de cámara · {manualEdit.keyframes.length} puntos en {keyframeGroups.length} tramos de tiempo</summary>
          <div className="clip-editor-manual-keyframe-groups" aria-label="Puntos de encuadre agrupados por tiempo">
            {keyframeGroups.map((group) => <section className="clip-editor-manual-keyframe-group" key={group.start}>
              <h4>{clock(selectionStart + group.start)}–{clock(selectionStart + Math.min(selectionEnd - selectionStart, group.end))} <small>{group.points.length} puntos</small></h4>
              <div className="clip-editor-manual-mark-list">{group.points.map((keyframe) => {
                const index = manualEdit.keyframes.findIndex((point) => point.t === keyframe.t);
                return <div key={keyframe.t}><button type="button" className="clip-link" onClick={() => seekSourceVideo(selectionStart + keyframe.t)}>Toma {index + 1} · {preciseClock(selectionStart + keyframe.t)}</button><button type="button" className="clip-editor-remove" disabled={rendering || busy} onClick={() => removeManualKeyframe(keyframe.t)}>Quitar</button></div>;
              })}</div>
            </section>)}
          </div>
        </details>}
        {manualEdit.splitShots.length > 0 && <div className="clip-editor-manual-mark-list" aria-label="Divisiones de pantalla">
          {manualEdit.splitShots.map((shot, index) => <div className={manualEditingSplitStart === shot.start ? "is-selected" : ""} key={shot.start}><button type="button" className="clip-link" onClick={() => editManualSplit(shot)}>División {index + 1} · {preciseClock(selectionStart + shot.start)}–{preciseClock(selectionStart + shot.end)}<small>Ajustar áreas</small></button><button type="button" className="clip-editor-remove" disabled={rendering || busy} onClick={() => removeManualSplit(shot.start)}>Quitar</button></div>)}
        </div>}
        <div className="clip-editor-manual-footer"><span>{manualEdit.keyframes.length ? "Los puntos se interpolan con movimiento suave." : "Sin puntos, se usará un recorte centrado."} {manualEdit.splitShots.length ? "Las divisiones se aplicarán exactamente en los tramos marcados." : ""}</span><button type="button" className="clip-link" disabled={rendering || busy || (!manualEdit.keyframes.length && !manualEdit.splitShots.length)} onClick={resetManualMarks}>Limpiar marcas</button></div>
        {manualMessage && <p className="clips-message" role="status">{manualMessage}</p>}
      </div>}
      {hasVideo && !manualMode && layout === "crop" && <p className="tracking-mode-note">Mantiene un recorte vertical estable. Si detecta rostros, elige una posición que conserve mejor al sujeto durante el clip; no mueve la cámara.</p>}
      {hasVideo && !manualMode && layout === "blur" && <p className="tracking-mode-note">Conserva el cuadro completo y lo centra sobre un fondo desenfocado.</p>}
      </div>
    </section>
    </div>
      </div>
    </div>

    {hasVideo && <OverviewTimeline
      timeline={buildTimeline({
        start: selectionStart,
        end: selectionEnd,
        teaser: clip.teaser ?? null,
        keyframes: manualMode ? manualEdit.keyframes : [],
        splitShots: manualMode ? manualEdit.splitShots : [],
        streamer: manualMode ? manualStreamer : null,
        captions: captionStyle === "none" ? [] : captionDrafts,
        meme: humorMode && layout === "follow" && !manualMode ? { setup: memeDraft.setup, punch: memeDraft.punch, punchAt: memeDraft.punchAt.trim() !== "" && Number.isFinite(Number(memeDraft.punchAt)) ? Number(memeDraft.punchAt) : null } : null,
      })}
      playhead={sourcePlayerOpen ? previewTime : null}
      onSeek={sourcePlayerOpen ? (seconds) => seekSourceVideo(selectionStart + seconds) : null}
      onOpenTab={setRequestedTab}
      hint={sourcePlayerOpen ? "Arrastra sobre las filas para mover el video. Pulsa una marca para editarla." : "Pulsa una marca para editarla. Para mover el video desde aquí, abre «Edición manual» o «Elegir hablantes»."}
    />}
    {hasVideo && <p className="clip-editor-shortcuts" aria-label="Atajos de teclado">
      <span><kbd>Ctrl</kbd>+<kbd>S</kbd> guardar</span>
      {sourcePlayerOpen && <span><kbd>Espacio</kbd> reproducir</span>}
      {sourcePlayerOpen && <span><kbd>←</kbd><kbd>→</kbd> un fotograma · con <kbd>Mayús</kbd> un segundo</span>}
      {manualMode && <span><kbd>Ctrl</kbd>+<kbd>Z</kbd> deshacer</span>}
    </p>}

    <footer className="clip-editor-footer">
      {message && <p className="clips-message" role="status">{message}</p>}
      <button type="button" className="clip-editor-save" disabled={!canSave} onClick={() => void save()}>{busy ? manualMode && manualEditChanged ? "Aplicando cambios…" : "Guardando cambios…" : manualMode && manualEditChanged ? "Guardar y aplicar" : "Guardar cambios"}</button>
      <button type="button" className={`asset-action-button clip-editor-render${rendering ? " is-running" : ""}`} style={rendering ? { "--progress": `${Math.max(0, Math.min(100, clip.renderProgress))}%` } as CSSProperties : undefined} disabled={busy || rendering || objectSelectMode || markingSubjectIndex !== null || Boolean(manualMode && manualGeometryBlock)} onClick={() => void render()}>{rendering ? `Renderizando ${clip.renderProgress}%` : clip.renderState === "completed" ? "Renderizar de nuevo" : "Guardar y renderizar"}</button>
    </footer>
  </div>;
}
