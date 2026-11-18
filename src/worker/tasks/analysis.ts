import "@/lib/network";
import { viralEditRenderOptions } from "@/lib/viral-edit/plan";
import { randomUUID } from "node:crypto";
import { isCancelled, throwIfCancelled } from "@/lib/cancellation";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, asc, desc, eq, isNotNull, ne, or } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { channels, clips, mediaAssets, projects, transcriptionChunks, transcripts, videoJobs } from "@/lib/db/schema";
import { getJobQueue, RENDER_QUEUE, type ClipsTask, type TranscriptionTask } from "@/lib/queue";
import { buildClipNarrationKey, getLocalObjectPath, removeObject, writeObject } from "@/lib/storage";
import { ProviderError, type TimedSegment, type TimedWord } from "@/lib/providers/deepgram";
import { expandMovieNarrationScript, fallbackFramingRecommendation, proposeClips, proposeMovieChapter, recommendFramingMode, refineClips } from "@/lib/ai/clips";
import { withProviderWaits } from "@/lib/ai/rate-limit";
import { transcribeWith } from "@/lib/ai/transcribe";
import { isolateVocals, vocalIsolationAvailable } from "@/lib/ai/vocal-isolation";
import { diarizeLocally, labelWithSpeakers, localDiarizationAvailable } from "@/lib/ai/local-diarization";
import { resolveAi, withConfiguredAiFallback, type ResolvedAi } from "@/lib/ai/settings";
import { PROVIDERS } from "@/lib/ai/catalog";
import { appendClipBackfill, byPriority, penalized, applyRefinements, buildCutPoints, buildTranscriptOverview, clipDurationPreset, clipRequestSchema, clipSelectionScoreFloor, dropRepeatedClips, excerptFor, isGtaviKickStreamer, isNormalKickStreamer, normalizeCandidates, storedClipRequest, teaserWithin, type ClipContext, type ClipRequest, type CreatorResult, type ExistingClip } from "@/lib/clips/select";
import { reactionTail } from "@/lib/clips/reaction-tail";
import { resolveModeProfile } from "@/lib/clips/mode-profiles";
import { alignMovieHighlightShotCuts } from "@/lib/clips/movie-highlights";
import { comparePairwise, judgeClips } from "@/lib/ai/clip-judge";
import { applyPairwiseOrder, MAX_FINALISTS, type Finalist } from "@/lib/clips/pairwise";
import { framabilityEvidence, pauseBeforePayoffEvidence, turnTakingEvidence } from "@/lib/clips/viral-signals";
import { scanClip } from "@/lib/video/tracking/clip-scan";
import { commentMomentsIn } from "@/lib/clips/comment-moments";
import { loadCommentMoments } from "@/lib/clips/comment-moments-store";
import { describeKickGameMomentsWithFrames, describeKickStreamMomentsWithFrames, judgeClipsWithFrames, rewriteMovieNarrationWithFrames, supportsImages } from "@/lib/ai/clip-visual-judge";
import { judgeScore, mergeVisualVerdict, rankPool } from "@/lib/clips/judge";
import { clipSignals, signalScore } from "@/lib/clips/signals";
import { loadHeatmap, replayCues } from "@/lib/clips/replay-heatmap";
import { OPENING_NOTES, openingCheck } from "@/lib/clips/opening";
import { ENDING_NOTES, endingCheck } from "@/lib/clips/ending";
import { prepareTranscriptCutsForReview } from "@/lib/clips/review-cut-prep";
import { clipsFromSignals } from "@/lib/clips/signal-clips";
import { traceRound } from "@/lib/video/tracking/round-trace";
import { clipDetectionConfigured, enqueueClipDetection } from "@/lib/clips/jobs";
import { extractAudioChunkForRetry, extractAudioChunks, inspectMedia, probeStreams } from "@/lib/video/ffmpeg";
import { sampleSparseVisualActionCues, sampleStreamerVisualActionCues, streamerVisualScanWindows, type VisualActionCue } from "@/lib/video/faces";
import { identifySportsProfile } from "@/lib/video/sports";
import { audioCuesFor, musicCuesFor } from "@/lib/video/audio-energy";
import { audioEventsFor } from "@/lib/video/audio-events";
import { sportsMomentsFor } from "@/lib/video/sports-moments";
import { celebrationEnd } from "@/lib/clips/celebration";
import { actionFollowThroughEnd, actionSetupStart } from "@/lib/clips/action-follow-through";
import { chooseHook } from "@/lib/clips/hook";
import { localAudioCues } from "@/lib/video/hook-envelope";
import { DEFAULT_RENDER_OPTIONS, failure, jobNotStopped, maxRetries, waitingNote } from "../shared";
import { defaultImprovements } from "@/lib/clips/render-defaults";
import { hookShouldStartOff } from "@/lib/clips/hook-learning";
import { buildCreatorResults } from "@/lib/clips/creator-taste";
import { frameKinds, framePenalty } from "@/lib/video/frame-check";
import { pickOpening } from "@/lib/clips/opening-pick";
import { STANDALONE_NOTES, standaloneCheck } from "@/lib/clips/standalone";
import { readHookEffect } from "@/lib/clips/hook-learning-store";
import type { ClipModelConfig } from "@/lib/ai/clips";
import { humorDefaults, humorLevelOf, humorRenderOptions, humorWholeVideo, insertHumorClips, memesForClips, wholeVideoClipExists } from "./humor-clips";
import { synthesizeMovieNarration } from "@/lib/ai/movie-narration";
import { captionStyleForEditorialProfile } from "@/lib/clips/caption-style";

type TranscriptionJob = typeof videoJobs.$inferSelect;

/** Prefer real pauses between turns for movie chapter edges; fall back to even time slices when none are nearby. */
function movieChapterRanges(duration: number, count: number, segments: TimedSegment[]) {
  if (count <= 1) return [{ start: 0, end: duration }];
  const targetSpan = duration / count;
  const ordered = [...segments].sort((left, right) => left.start - right.start);
  const boundaries = [0];
  for (let index = 1; index < count; index += 1) {
    const target = targetSpan * index;
    const previous = boundaries[index - 1];
    const lower = Math.max(previous + targetSpan * 0.55, target - Math.min(90, targetSpan * 0.22));
    const upper = Math.min(duration - (count - index) * targetSpan * 0.55, target + Math.min(90, targetSpan * 0.22));
    let best: { at: number; score: number } | null = null;
    for (let cursor = 1; cursor < ordered.length; cursor += 1) {
      const prior = ordered[cursor - 1];
      const next = ordered[cursor];
      const gap = next.start - prior.end;
      if (gap < 0.35) continue;
      const at = (prior.end + next.start) / 2;
      if (at < lower || at > upper) continue;
      const score = Math.abs(at - target) - Math.min(gap, 8) * 1.25;
      if (!best || score < best.score) best = { at, score };
    }
    boundaries.push(best?.at ?? target);
  }
  boundaries.push(duration);
  return Array.from({ length: count }, (_, index) => ({ start: boundaries[index], end: boundaries[index + 1] }));
}

/** Starts the clip search that follows a finished transcription. Safe to call twice: the job key is fixed per transcription. */
async function queueAutomaticClipSearch(job: TranscriptionJob, clipRequest: ClipRequest, hasSpeech: boolean, allowVisualAction: boolean) {
  const visualOnlyMode = allowVisualAction && (clipRequest.layout === "motion" || isGtaviKickStreamer(clipRequest));
  if (process.env.CLIPS_AUTO === "false" || (!hasSpeech && !visualOnlyMode && clipRequest.contentMode !== "music" && clipRequest.contentMode !== "humor") || !await clipDetectionConfigured()) return;
  await enqueueClipDetection({
    ownerId: job.ownerId,
    projectId: job.projectId,
    assetId: job.assetId,
    transcriptJobId: job.id,
    request: clipRequest,
    idempotencyKey: `auto-clips:${job.id}`,
  }).catch(() => console.error("Automatic clip detection could not be queued", { jobId: job.id }));
}

/** Marks the transcription done unless the user paused or cancelled it meanwhile; false when it was stopped. */
async function completeTranscription(jobId: string) {
  const [completed] = await getDatabase().update(videoJobs).set({ state: "completed", progress: 100, errorCode: null, errorMessage: null, updatedAt: new Date() })
    .where(and(eq(videoJobs.id, jobId), jobNotStopped)).returning({ id: videoJobs.id });
  return Boolean(completed);
}

export async function processTranscription(task: TranscriptionTask, attempt: number) {
  const db = getDatabase();
  const [job] = await db.select().from(videoJobs).where(and(eq(videoJobs.id, task.jobId), eq(videoJobs.ownerId, task.ownerId))).limit(1);
  if (!job) return;
  if (job.state === "completed" || job.state === "cancelled" || job.state === "paused") return;

  const [existingTranscript] = await db.select({ id: transcripts.id, timedSegments: transcripts.timedSegments }).from(transcripts).where(and(eq(transcripts.jobId, job.id), eq(transcripts.ownerId, job.ownerId))).limit(1);
  if (existingTranscript) {
    // The transcript was saved but the worker stopped before finishing (crash, closed window): finish now, and start
    // the clip search that would have followed.
    if (await completeTranscription(job.id)) {
      const options = job.options ?? {};
      const clipRequest = clipRequestSchema.safeParse(storedClipRequest(options));
      const [asset] = await db.select({ hasVideo: mediaAssets.hasVideo, mediaType: mediaAssets.mediaType }).from(mediaAssets).where(and(eq(mediaAssets.id, job.assetId), eq(mediaAssets.ownerId, job.ownerId))).limit(1);
      if (clipRequest.success) {
        const allowVisualAction = clipRequest.data.layout === "motion" && asset?.hasVideo === true;
        const allowGtavi = isGtaviKickStreamer(clipRequest.data) && (asset?.hasVideo === true || asset?.mediaType.startsWith("video/"));
        await queueAutomaticClipSearch(job, clipRequest.data, Boolean(existingTranscript.timedSegments?.length), allowVisualAction || allowGtavi);
      }
    }
    return;
  }

  const [asset] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, task.assetId), eq(mediaAssets.ownerId, task.ownerId))).limit(1);
  if (!asset || asset.state !== "uploaded") {
    await db.update(videoJobs).set({ state: "failed", errorCode: "source_unavailable", errorMessage: "El archivo original no está disponible para procesar.", updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    return;
  }
  const ai = await resolveAi("transcription");
  if (!ai) {
    await db.update(videoJobs).set({ state: "failed", errorCode: "provider_not_configured", errorMessage: "Configura un proveedor de transcripción (Deepgram, OpenAI o Groq) en Administración.", updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    return;
  }

  const workDirectory = await mkdtemp(join(tmpdir(), `clipia-${job.id}-`));
  try {
    await db.update(videoJobs).set({ state: "running", progress: Math.max(5, job.progress), errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    // The source is read in place; only the extracted audio chunks go to the temporary folder.
    const sourcePath = getLocalObjectPath(asset.objectKey);
    const inspected = await inspectMedia(sourcePath);
    if (asset.sha256 && asset.sha256 !== inspected.sha256) {
      await db.update(videoJobs).set({ state: "failed", errorCode: "source_integrity_error", errorMessage: "El archivo almacenado no coincide con la huella registrada durante la carga.", updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      return;
    }
    const streams = await probeStreams(sourcePath);
    await db.update(mediaAssets).set({ sha256: inspected.sha256, mediaType: inspected.mime, durationSeconds: streams.durationSeconds, hasVideo: streams.hasVideo }).where(eq(mediaAssets.id, asset.id));

    const chunkSeconds = Number(process.env.TRANSCRIPTION_CHUNK_SECONDS ?? 480);
    const { chunks, sourceDuration } = await extractAudioChunks(sourcePath, workDirectory, chunkSeconds);
    const priorChunks = await db.select().from(transcriptionChunks).where(and(eq(transcriptionChunks.jobId, job.id), eq(transcriptionChunks.ownerId, job.ownerId))).orderBy(asc(transcriptionChunks.chunkIndex));
    const knownChunks = new Set(priorChunks.map((chunk) => chunk.chunkIndex));
    let activeTranscriptionAi = ai;
    // Música: the lyrics are transcribed from the voice alone (Demucs), not from voice and instruments together.
    const requestedMode = clipRequestSchema.safeParse(storedClipRequest(job.options ?? {}));
    const transcribeVocals = requestedMode.success && requestedMode.data.contentMode === "music" && vocalIsolationAvailable();

    for (let index = 0; index < chunks.length; index += 1) {
      if (knownChunks.has(index)) continue;
      const chunk = chunks[index];
      const progress = Math.min(90, 10 + Math.floor(((index + 1) / chunks.length) * 78));
      await db.update(videoJobs).set({ state: "running", progress, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const songVoicePath = join(workDirectory, `song-voice-${String(index).padStart(5, "0")}.wav`);
      const chunkInput = transcribeVocals && await isolateVocals(sourcePath, songVoicePath, chunk.offsetSeconds, chunk.durationSeconds) ? songVoicePath : chunk.path;
      const { value: initialResult, ai: initialChunkAi } = await withConfiguredAiFallback("transcription", activeTranscriptionAi, (candidate) =>
        withProviderWaits(() => transcribeWith(candidate, chunkInput, chunk.offsetSeconds), { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) }));
      let result = initialResult;
      let chunkAi = initialChunkAi;
      if (!result.timedSegments.length) {
        const retryPath = join(workDirectory, `retry-chunk-${String(index).padStart(5, "0")}.wav`);
        try {
          await extractAudioChunkForRetry(sourcePath, retryPath, chunk.offsetSeconds, chunk.durationSeconds);
          const retry = await withConfiguredAiFallback("transcription", chunkAi, async (candidate) => {
            const retried = await withProviderWaits(() => transcribeWith(candidate, retryPath, chunk.offsetSeconds), { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) });
            if (!retried.timedSegments.length) throw new ProviderError("El audio normalizado tampoco devolvió segmentos con tiempo.", "empty_timed_transcript", true);
            return retried;
          });
          result = retry.value;
          chunkAi = retry.ai;
          console.info("Audio re-extracted after empty timed transcript", { jobId: job.id, chunk: index, provider: chunkAi.provider, recoveredSegments: result.timedSegments.length });
        } catch (error) {
          if (isCancelled()) throw error;
          console.warn("Normalized audio retry did not recover timed speech; preserving the original result for visual action analysis", {
            jobId: job.id,
            chunk: index,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (!result.timedSegments.length && vocalIsolationAvailable()) {
        // Music can cover the voice: one last try with the voice alone (Demucs, on this computer).
        const vocalsPath = join(workDirectory, `vocals-chunk-${String(index).padStart(5, "0")}.wav`);
        try {
          if (await isolateVocals(sourcePath, vocalsPath, chunk.offsetSeconds, chunk.durationSeconds)) {
            const retried = await withProviderWaits(() => transcribeWith(chunkAi, vocalsPath, chunk.offsetSeconds), { onWait: waitingNote(job.id, PROVIDERS[chunkAi.provider].label) });
            if (retried.timedSegments.length) {
              result = retried;
              console.info("Speech recovered from the isolated voice", { jobId: job.id, chunk: index, recoveredSegments: retried.timedSegments.length });
            }
          }
        } catch (error) {
          if (isCancelled()) throw error;
          console.warn("Isolated-voice retry did not recover timed speech", { jobId: job.id, chunk: index, error: error instanceof Error ? error.message : String(error) });
        }
      }
      activeTranscriptionAi = chunkAi;
      const segments: TimedSegment[] = result.timedSegments;
      await db.insert(transcriptionChunks).values({
        jobId: job.id,
        ownerId: job.ownerId,
        chunkIndex: index,
        startSeconds: chunk.offsetSeconds,
        durationSeconds: result.durationSeconds ?? chunk.durationSeconds,
        provider: chunkAi.provider,
        model: chunkAi.model,
        providerRequestId: result.requestId,
        language: result.language,
        text: result.text,
        timedSegments: segments,
        timedWords: result.timedWords,
      }).onConflictDoNothing();
      knownChunks.add(index);
    }

    const completedChunks = await db.select().from(transcriptionChunks).where(and(eq(transcriptionChunks.jobId, job.id), eq(transcriptionChunks.ownerId, job.ownerId))).orderBy(asc(transcriptionChunks.chunkIndex));
    if (completedChunks.length !== chunks.length) throw new Error("CHUNK_RESULTS_INCOMPLETE");
    const fullText = completedChunks.map((chunk) => chunk.text.trim()).filter(Boolean).join("\n");
    const languages = [...new Set(completedChunks.map((chunk) => chunk.language).filter((language): language is string => Boolean(language)))];
    let timedSegments = completedChunks.flatMap((chunk) => chunk.timedSegments ?? []).sort((a, b) => a.start - b.start);
    // Keep precise word timings from chunks that provide them. Caption generation fills only the
    // untimed segment ranges, so one legacy/provider chunk no longer erases every timed word.
    const mergedTimedWords = completedChunks.flatMap((chunk) => chunk.timedWords ?? []).sort((a, b) => a.start - b.start);
    let timedWords: TimedWord[] | null = mergedTimedWords.length ? mergedTimedWords : null;
    // Who speaks when, on this computer, when the provider gave no speakers (Whisper, Groq). Measured on 11 clips it
    // frames as well as Deepgram's speakers, so it is only a fallback.
    if (timedSegments.length && !timedSegments.some((segment) => segment.speaker) && localDiarizationAvailable()) {
      const turns = await diarizeLocally(sourcePath);
      if (turns?.length) {
        timedSegments = labelWithSpeakers(timedSegments, turns);
        if (timedWords) timedWords = labelWithSpeakers(timedWords, turns);
        console.info("Speakers added on this computer", { jobId: job.id, turns: turns.length, speakers: new Set(turns.map((turn) => turn.speaker)).size });
      }
    }

    const chunkProviders = [...new Set(completedChunks.map((chunk) => chunk.provider))];
    const chunkModels = [...new Set(completedChunks.map((chunk) => chunk.model))];
    await db.insert(transcripts).values({
      jobId: job.id,
      ownerId: job.ownerId,
      provider: chunkProviders.length === 1 ? chunkProviders[0] : "mixed",
      model: chunkModels.length === 1 ? chunkModels[0] : "mixed",
      language: languages.length === 1 ? languages[0] : null,
      text: fullText,
      timedSegments,
      timedWords,
    }).onConflictDoNothing();
    // The user may select this saved video while transcription is already running; re-read
    // options at the end so the in-flight worker can still apply the automatic recommendation.
    const [latestJobOptions] = await db.select({ options: videoJobs.options }).from(videoJobs).where(eq(videoJobs.id, job.id)).limit(1);
    const jobOptions = latestJobOptions?.options ?? job.options ?? {};
    const requestedOptions = storedClipRequest(jobOptions);
    let clipRequest = clipRequestSchema.parse(requestedOptions);
    if (jobOptions.autoRecommend === true && clipRequest.contentMode !== "king_league_italy" && clipRequest.contentMode !== "movie_highlights" && !isGtaviKickStreamer(clipRequest)) {
      let visualMotion: { windows: number; peaks: number; averageStrength: number } | null = null;
      let visualActionCues: VisualActionCue[] = [];
      if (streams.hasVideo) {
        try {
          visualActionCues = await sampleSparseVisualActionCues(sourcePath, 0, sourceDuration, 16);
          const windows = streamerVisualScanWindows(0, sourceDuration, 8, 30);
          visualMotion = { windows: windows.length, peaks: visualActionCues.length, averageStrength: visualActionCues.length ? Math.round(visualActionCues.reduce((sum, cue) => sum + cue.strength, 0) / visualActionCues.length) : 0 };
        } catch (error) {
          console.info("Visual motion sampling skipped for framing recommendation", { jobId: job.id, detail: error instanceof Error ? error.message : "unknown" });
        }
      }
      const context = {
        sourceTitle: asset.originalName,
        sourceUrl: asset.sourceUrl,
        transcriptOverview: buildTranscriptOverview(timedSegments),
        videoAspectRatio: streams.width && streams.height ? streams.width / streams.height : null,
        visualMotion,
        visualActionCues,
      };
      const clipsAi = await resolveAi("clips").catch(() => null);
      const recommendation = clipsAi
        ? await withConfiguredAiFallback("clips", clipsAi, (candidate) => withProviderWaits(() => recommendFramingMode(candidate, context), { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) })).then(({ value }) => value).catch((error) => {
          console.error("Framing recommendation failed; applying safe default", { jobId: job.id, detail: error instanceof Error ? error.message : "unknown" });
          return fallbackFramingRecommendation(context);
        })
        : fallbackFramingRecommendation(context);
      clipRequest = clipRequestSchema.parse({ ...clipRequest, layout: recommendation.layout, contentMode: recommendation.contentMode, motionTarget: recommendation.motionTarget });
      await db.update(videoJobs).set({ options: { ...jobOptions, clipRequest, recommendation }, progress: Math.max(95, job.progress), updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    }
    // Paused or cancelled while finishing: the transcript stays saved and resuming completes it without new calls.
    if (!await completeTranscription(job.id)) return;
    console.info("Video transcription completed", { jobId: job.id, chunks: completedChunks.length, durationSeconds: sourceDuration });
    await queueAutomaticClipSearch(job, clipRequest, timedSegments.length > 0, streams.hasVideo && (clipRequest.layout === "motion" || isGtaviKickStreamer(clipRequest)));
  } catch (error) {
    // Paused, cancelled or deleted by the user while running: their action already set the state.
    if (isCancelled()) return;
    const problem = failure(error);
    const canRetry = problem.retryable && attempt < maxRetries;
    await db.update(videoJobs).set({
      state: canRetry ? "retrying" : "failed",
      errorCode: problem.code,
      errorMessage: problem.message,
      updatedAt: new Date(),
    }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    if (canRetry) throw new Error(problem.code);
    console.error("Video transcription failed", { jobId: job.id, code: problem.code, detail: problem.detail });
  } finally {
    await rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function processClipDetection(task: ClipsTask, attempt: number) {
  const db = getDatabase();
  const [job] = await db.select().from(videoJobs).where(and(eq(videoJobs.id, task.jobId), eq(videoJobs.ownerId, task.ownerId), eq(videoJobs.kind, "clips"))).limit(1);
  if (!job || job.state === "completed" || job.state === "cancelled" || job.state === "paused") return;
  const fail = (code: string, message: string) => db.update(videoJobs).set({ state: "failed", errorCode: code, errorMessage: message, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));

  const jobOptions = job.options ?? {};
  if (!job.sourceJobId) {
    await fail("transcript_missing", "No se encontró la transcripción asociada. Vuelve a analizar este archivo.");
    return;
  }
  const parsedRequest = clipRequestSchema.safeParse(storedClipRequest(jobOptions));
  if (!parsedRequest.success) {
    console.warn("Clip search options failed validation", {
      jobId: job.id,
      issuePaths: parsedRequest.error.issues.map((issue) => issue.path.join(".")),
      issueCodes: parsedRequest.error.issues.map((issue) => issue.code),
    });
    await fail("invalid_clip_request", "No se pudieron validar las opciones de esta búsqueda. Iníciala de nuevo.");
    return;
  }
  const [transcript] = await db.select().from(transcripts).where(and(eq(transcripts.jobId, job.sourceJobId), eq(transcripts.ownerId, job.ownerId))).limit(1);
  if (!transcript) {
    await fail("transcript_missing", "Primero hay que completar la transcripción de este archivo.");
    return;
  }
  const [asset] = await db.select({ durationSeconds: mediaAssets.durationSeconds, originalName: mediaAssets.originalName, objectKey: mediaAssets.objectKey, sourceUrl: mediaAssets.sourceUrl, hasVideo: mediaAssets.hasVideo, mediaType: mediaAssets.mediaType }).from(mediaAssets).where(and(eq(mediaAssets.id, job.assetId), eq(mediaAssets.ownerId, job.ownerId))).limit(1);

  const ai = await resolveAi("clips");
  if (!ai) {
    await fail("provider_not_configured", "Configura un proveedor de IA para detectar clips en Administración.");
    return;
  }

  let clipRequest = parsedRequest.data;
  let activeAi: ResolvedAi = ai;
  const runClipAi = async <T,>(operation: (candidate: ResolvedAi) => Promise<T>) => {
    const result = await withConfiguredAiFallback("clips", activeAi, operation);
    activeAi = result.ai;
    return result.value;
  };
  if (jobOptions.autoRecommend === true && clipRequest.contentMode !== "king_league_italy" && clipRequest.contentMode !== "movie_story" && clipRequest.contentMode !== "movie_highlights" && !isGtaviKickStreamer(clipRequest)) {
    await db.update(videoJobs).set({ state: "running", progress: 5, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    const context = { sourceTitle: asset?.originalName.replace(/\.[^.]+$/, "").slice(0, 180), sourceUrl: asset?.sourceUrl, transcriptOverview: buildTranscriptOverview(transcript.timedSegments ?? []) };
    const recommendation = await runClipAi((candidate) => withProviderWaits(() => recommendFramingMode(candidate, context), { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) })).catch((error) => {
      console.error("Framing recommendation failed for a saved transcript; applying safe default", { jobId: job.id, detail: error instanceof Error ? error.message : "unknown" });
      return fallbackFramingRecommendation(context);
    });
    clipRequest = clipRequestSchema.parse({ ...clipRequest, layout: recommendation.layout, contentMode: recommendation.contentMode, motionTarget: recommendation.motionTarget });
    await db.update(videoJobs).set({ options: { ...jobOptions, clipRequest, recommendation }, progress: 8, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
  }

  try {
    await db.update(videoJobs).set({ state: "running", progress: 15, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    const segments = transcript.timedSegments ?? [];
    const musicMode = clipRequest.contentMode === "music";
    const isKickStream = clipRequest.contentMode === "kick_streamer";
    const kickGtaviMode = isGtaviKickStreamer(clipRequest);
    const kickNormalMode = isNormalKickStreamer(clipRequest);
    // "Charla y reacciones" is a third Kick profile; only it and GTAVI are persisted explicitly (Normal stays implicit).
    const kickCharlaMode = isKickStream && clipRequest.kickStreamerProfile === "charla";
    const kingLeagueMode = clipRequest.contentMode === "king_league_italy";
    const movieHighlightsMode = clipRequest.contentMode === "movie_highlights";
    // A selected action-follow mode can work from the video even when speech recognition has no timed text.
    // Other framing modes keep their existing transcript requirement.
    const visualActionOnly = clipRequest.layout === "motion" && segments.length === 0;
    const musicSignalOnly = musicMode && segments.length === 0;
    const kickGtaviVisualOnly = kickGtaviMode && segments.length === 0;
    let visualActionCues: VisualActionCue[] | undefined;
    const sourceTitle = asset?.originalName.replace(/\.[^.]+$/, "").slice(0, 180);
    const transcriptOverview = buildTranscriptOverview(segments);
    // Humor asks the AI for the meme text of each clip, looking at frames of it (lib/ai/meme-text).
    const askAi = <T,>(operation: (config: ClipModelConfig) => Promise<T>) => runClipAi((candidate) => withProviderWaits(() => operation(candidate), { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) }));
    const humorLevel = humorLevelOf(clipRequest.humorLevel);
    if (clipRequest.contentMode === "movie_story") {
      if (!asset?.objectKey || !asset.durationSeconds || (!asset.mediaType.startsWith("video/") && asset.hasVideo !== true)) throw new ProviderError("El modo Película requiere un video con duración detectada.", "movie_video_required", false);
      if (!segments.length) throw new ProviderError("Transcribe la película antes de crear sus partes narradas.", "movie_transcript_empty", false);
      const movieDuration = asset.durationSeconds;
      const clipDurations = clipDurationPreset(clipRequest);
      const chapterCount = Math.max(1, Math.min(clipRequest.maxClips, Math.floor(movieDuration / Math.max(clipDurations.min, 1))));
      const chapters = movieChapterRanges(movieDuration, chapterCount, segments);
      const existingMovieClips = await db.select({ start: clips.startSeconds, end: clips.endSeconds, title: clips.title, reason: clips.reason, renderOptions: clips.renderOptions }).from(clips)
        .where(and(eq(clips.assetId, job.assetId), eq(clips.ownerId, job.ownerId)));
      const existingStoryClips = existingMovieClips.filter((clip) => clip.renderOptions?.contentMode === "movie_story");
      const narrationKeys: string[] = [];
      const storyClips: Array<typeof clips.$inferInsert> = [];
      const reportMovieChapterProgress = async (chapterIndex: number, stage: number) => {
        const progress = Math.min(85, 16 + Math.floor(((chapterIndex + stage) / chapterCount) * 69));
        await db.update(videoJobs).set({ progress, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      };
      try {
        for (let index = 0; index < chapterCount; index += 1) {
          throwIfCancelled();
          await reportMovieChapterProgress(index, 0.05);
          const { start: chapterStart, end: chapterEnd } = chapters[index];
          const chapterSpan = chapterEnd - chapterStart;
          const chapterMinClipSeconds = Math.max(3, Math.min(clipDurations.min, chapterSpan * 0.75));
          const chapterMaxClipSeconds = Math.max(chapterMinClipSeconds, Math.min(clipDurations.max, chapterSpan));
          let chapterSegments = segments.filter((segment) => segment.end > chapterStart && segment.start < chapterEnd);
          if (!chapterSegments.length) {
            const middle = (chapterStart + chapterEnd) / 2;
            chapterSegments = segments
              .filter((segment) => Math.abs((segment.start + segment.end) / 2 - middle) <= 90)
              .sort((left, right) => Math.abs((left.start + left.end) / 2 - middle) - Math.abs((right.start + right.end) / 2 - middle))
              .slice(0, 16)
              .sort((left, right) => left.start - right.start);
          }
          if (!chapterSegments.length) {
            console.info("Movie Story chapter skipped because no nearby dialogue was transcribed", { jobId: job.id, chapter: index + 1, chapters: chapterCount });
            await reportMovieChapterProgress(index, 1);
            continue;
          }
          const chapterOverview = buildTranscriptOverview(segments.filter((segment) => segment.start < chapterEnd), 4500);
          const previousChapters = [
            ...existingStoryClips.map((clip) => ({ start: clip.start, end: clip.end, title: clip.title, summary: clip.reason })),
            ...storyClips.map((clip) => ({ start: clip.startSeconds!, end: clip.endSeconds!, title: clip.title!, summary: clip.reason! })),
          ].filter((chapter) => chapter.end <= chapterStart)
            .sort((left, right) => left.start - right.start)
            .slice(-24);
          const candidate = await askAi((config) => proposeMovieChapter(config, {
            segments: chapterSegments,
            language: transcript.language,
            start: chapterStart,
            end: chapterEnd,
            minClipSeconds: chapterMinClipSeconds,
            maxClipSeconds: chapterMaxClipSeconds,
            chapter: index + 1,
            chapters: chapterCount,
            overview: chapterOverview,
            previousChapters,
            sourceTitle,
            onWait: waitingNote(job.id, PROVIDERS[config.provider].label),
          }));
          await reportMovieChapterProgress(index, 0.35);
          if (!candidate) {
            await reportMovieChapterProgress(index, 1);
            continue;
          }
          const duplicate = [...existingStoryClips, ...storyClips.map((clip) => ({ start: clip.startSeconds!, end: clip.endSeconds! }))].some((clip) => {
            const overlap = Math.max(0, Math.min(candidate.end_seconds, clip.end) - Math.max(candidate.start_seconds, clip.start));
            return overlap / Math.max(1, Math.min(candidate.end_seconds - candidate.start_seconds, clip.end - clip.start)) > 0.6;
          });
          if (!duplicate) {
            const sceneSegments = segments.filter((segment) => segment.end > candidate.start_seconds && segment.start < candidate.end_seconds);
            const sceneTranscript = sceneSegments
              .map((segment) => `[${segment.start.toFixed(1)}-${segment.end.toFixed(1)} s] ${segment.text}`)
              .join("\n");
            const setupStart = Math.max(chapterStart, candidate.start_seconds - 180);
            const precedingSceneContext = buildTranscriptOverview(segments.filter((segment) => segment.start >= setupStart && segment.end <= candidate.start_seconds), 1_800);
            const storyContext = [...previousChapters.map((chapter) => `${chapter.title}: ${chapter.summary}`), precedingSceneContext].join("\n").slice(-7_500);
            let storyNarrationText: string | null = null;
            await reportMovieChapterProgress(index, 0.4);
            if (supportsImages(activeAi)) {
              try {
                storyNarrationText = await rewriteMovieNarrationWithFrames(activeAi, getLocalObjectPath(asset.objectKey), {
                  start: candidate.start_seconds,
                  end: candidate.end_seconds,
                  transcript: sceneTranscript,
                  context: storyContext,
                  narration: candidate.reason,
                });
              } catch (error) {
                throwIfCancelled();
                console.info("Movie Story visual narration pass unavailable; generating from the timed transcript", { jobId: job.id, chapter: index + 1, detail: error instanceof Error ? error.message : "unknown" });
              }
            }
            try {
              if (!storyNarrationText) {
                storyNarrationText = await askAi((config) => expandMovieNarrationScript(config, {
                  start: candidate.start_seconds,
                  end: candidate.end_seconds,
                  chapter: index + 1,
                  chapters: chapterCount,
                  segments: sceneSegments,
                  overview: storyContext,
                  previousChapters,
                  sourceTitle,
                  summary: candidate.reason,
                  onWait: waitingNote(job.id, PROVIDERS[config.provider].label),
                }));
              }
            } catch (error) {
              if (error instanceof ProviderError && ["movie_narration_length", "movie_narration_empty"].includes(error.code)) {
                console.warn("Movie Story chapter skipped after its narration could not be fitted; continuing with the next chapter", { jobId: job.id, chapter: index + 1, code: error.code, detail: error.detail });
                await reportMovieChapterProgress(index, 1);
                continue;
              }
              throw error;
            }
            await reportMovieChapterProgress(index, 0.7);
            await reportMovieChapterProgress(index, 0.8);
            let narration: Awaited<ReturnType<typeof synthesizeMovieNarration>>;
            try {
              narration = await synthesizeMovieNarration(storyNarrationText, clipRequest.movieNarrationVoice);
            } catch (error) {
              if (error instanceof ProviderError && error.code === "movie_tts_local_timeout") {
                console.warn("Movie Story chapter skipped because its local voice exceeded the adjusted timeout; continuing with the next chapter", { jobId: job.id, chapter: index + 1, detail: error.message });
                await reportMovieChapterProgress(index, 1);
                continue;
              }
              throw error;
            }
            await reportMovieChapterProgress(index, 0.9);
            const narrationSegments = narration.segments;
            throwIfCancelled();
            const maxChapterEnd = Math.min(chapterEnd, candidate.start_seconds + chapterMaxClipSeconds);
            const sceneEnd = Math.min(candidate.end_seconds, maxChapterEnd);
            const narrationEnd = Math.max(sceneEnd, candidate.start_seconds + narration.duration + 0.35);
            if (narrationEnd > maxChapterEnd + 0.05) {
              console.info("Movie Story chapter skipped because the narration does not fit without cutting it", { jobId: job.id, chapter: index + 1, narrationSeconds: Number(narration.duration.toFixed(2)), availableSeconds: Number((maxChapterEnd - candidate.start_seconds).toFixed(2)) });
              await reportMovieChapterProgress(index, 1);
              continue;
            }
            const narratedEnd = Math.min(maxChapterEnd, narrationEnd);
            const clipId = randomUUID();
            const narrationKey = buildClipNarrationKey(job.ownerId, job.assetId, clipId);
            narrationKeys.push(narrationKey);
            await writeObject(narrationKey, narration.wav);
            storyClips.push({
              id: clipId,
              rank: index + 1,
              startSeconds: candidate.start_seconds,
              endSeconds: narratedEnd,
              title: candidate.title.trim().slice(0, 120),
              hook: candidate.hook.trim().slice(0, 240),
              reason: candidate.reason,
              score: Math.max(70, Math.min(95, Math.round(candidate.score))),
              hashtags: [...new Set(candidate.hashtags.map((tag) => tag.replace(/^#+/, "").trim()).filter(Boolean))].slice(0, 8),
              excerpt: excerptFor(segments, candidate.start_seconds, narratedEnd),
              teaser: null,
              titleOptions: candidate.alt_titles,
              projectId: job.projectId,
              assetId: job.assetId,
              ownerId: job.ownerId,
              generationJobId: job.id,
              transcriptJobId: transcript.jobId,
              provider: activeAi.provider,
              model: activeAi.model,
              renderOptions: {
                ...DEFAULT_RENDER_OPTIONS,
                layout: "follow",
                contentMode: "movie_story",
                storyNarrationText,
                storyNarrationVoice: narration.model,
                storyNarrationAudioKey: narrationKey,
                storyNarrationDuration: narration.duration,
                storyNarrationSegments: narrationSegments,
                autoZoom: false,
                coldOpen: false,
                smoothCamera: true,
                splitMode: "never",
                captionKeywords: false,
                busyScene: true,
                autoLayout: false,
              },
              ...(process.env.CLIPS_AUTO_RENDER !== "false" ? { renderState: "queued" } : {}),
            });
          }
          await reportMovieChapterProgress(index, 1);
        }
        throwIfCancelled();
      } catch (error) {
        await Promise.allSettled(narrationKeys.map((key) => removeObject(key)));
        throw error;
      }
      const inserted = storyClips.length ? await db.insert(clips).values(storyClips).onConflictDoNothing().returning({ id: clips.id }) : [];
      const insertedIds = new Set(inserted.map((clip) => clip.id));
      const usedNarrationKeys = new Set(storyClips
        .filter((clip) => insertedIds.has(clip.id!))
        .map((clip) => clip.renderOptions?.storyNarrationAudioKey)
        .filter((key): key is string => typeof key === "string"));
      await Promise.allSettled(narrationKeys.filter((key) => !usedNarrationKeys.has(key)).map((key) => removeObject(key)));
      if (inserted.length && process.env.CLIPS_AUTO_RENDER !== "false") {
        const queue = await getJobQueue();
        for (const clip of inserted) await queue.send(RENDER_QUEUE, { clipId: clip.id, ownerId: job.ownerId }, { singletonKey: clip.id });
      }
      await db.update(videoJobs).set({
        state: "completed",
        progress: 100,
        errorCode: inserted.length ? null : "no_clips_found",
        errorMessage: inserted.length ? null : "No se encontraron partes nuevas suficientemente distintas de los clips de Película ya creados.",
        updatedAt: new Date(),
      }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      console.info("Movie Story chapters created in order", { jobId: job.id, requested: chapterCount, created: inserted.length, aiProvider: activeAi.provider });
      return;
    }
    // Humor: a short meme video is one clip, the whole video, with its meme text. There are no moments to search for.
    if (clipRequest.contentMode === "humor" && asset?.objectKey && humorWholeVideo(asset.durationSeconds)) {
      const duration = Math.round(asset.durationSeconds! * 1000) / 1000;
      if (await wholeVideoClipExists(job.assetId, job.ownerId, duration)) {
        await db.update(videoJobs).set({ state: "completed", progress: 100, errorCode: "no_clips_found", errorMessage: "La IA no encontró momentos nuevos distintos de los clips que ya tienes.", updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
        return;
      }
      await db.update(videoJobs).set({ progress: 40, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const excerpt = segments.map((segment) => segment.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 900);
      const [meme] = await memesForClips({ sourcePath: getLocalObjectPath(asset.objectKey), drafts: [{ startSeconds: 0, endSeconds: duration, title: sourceTitle ?? "", hook: "", excerpt }], language: transcript.language, level: humorLevel, sourceTitle, ask: askAi });
      throwIfCancelled();
      const title = (meme?.title || sourceTitle || "Video de humor").slice(0, 70);
      const english = /^(en|english)/i.test(transcript.language ?? "");
      const saved = await insertHumorClips({
        job,
        transcriptJobId: transcript.jobId,
        provider: activeAi.provider,
        model: activeAi.model,
        drafts: [{ startSeconds: 0, endSeconds: duration, title, hook: (meme?.summary || title).slice(0, 140), excerpt, reason: "Video corto de humor: se usa completo con un texto de meme encima.", hashtags: english ? ["funny", "meme", "humor"] : ["humor", "meme", "memes"] }],
        memes: [meme],
      });
      await db.update(videoJobs).set({ state: "completed", progress: 100, errorCode: saved ? null : "no_clips_found", errorMessage: saved ? null : "No se pudo guardar el clip de humor.", updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      console.info("Humor clip made from the whole video", { jobId: job.id, seconds: duration, memeText: Boolean(meme) });
      return;
    }
    const sportsProfile = clipRequest.layout === "motion"
      ? identifySportsProfile([sourceTitle, transcriptOverview, clipRequest.focus].filter(Boolean).join(" "))
      : null;
    if ((clipRequest.layout === "motion" || isKickStream) && asset?.objectKey && asset.durationSeconds) {
      try {
        await db.update(videoJobs).set({ progress: 18, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
        const visualSourcePath = getLocalObjectPath(asset.objectKey);
        visualActionCues = isKickStream
          ? await sampleStreamerVisualActionCues(visualSourcePath, 0, asset.durationSeconds)
          : await sampleSparseVisualActionCues(visualSourcePath, 0, asset.durationSeconds, 24);
        if (visualActionCues.length) console.info(isKickStream ? "Kick visual movement scan completed" : sportsProfile ? "Sports visual movement scan completed" : "Action visual movement scan completed", { jobId: job.id, cues: visualActionCues.length });
      } catch (error) {
        console.warn(isKickStream ? "Kick movement scan unavailable; using transcript context only" : "Visual movement scan unavailable; using transcript context only", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    // Moment scoring is audiovisual regardless of crop mode. Keep this bounded scan separate from camera tracking:
    // it only gives the selector timing evidence and never changes the render layout.
    if (!visualActionCues && !isKickStream && !musicMode && asset?.hasVideo && asset.objectKey && asset.durationSeconds) {
      try {
        await db.update(videoJobs).set({ progress: 18, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
        visualActionCues = await sampleSparseVisualActionCues(getLocalObjectPath(asset.objectKey), 0, asset.durationSeconds, 24);
        if (visualActionCues.length) console.info("Clip-selection visual scan completed", { jobId: job.id, cues: visualActionCues.length });
      } catch (error) {
        if (isCancelled()) throw error;
        console.warn("Clip-selection visual scan unavailable; using transcript, audio and audience evidence", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    // Music mode scans RMS, rhythm and broad spectral changes together; its half-second RMS profile also serves the
    // ordinary audio cue reader below. Other modes keep using the existing lightweight RMS-only pass.
    const musicCues = musicMode && asset?.objectKey
      ? await musicCuesFor(asset.objectKey, getLocalObjectPath(asset.objectKey)).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("Music audio scan unavailable; using lyric timings and the basic RMS scan", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return [];
      })
      : [];
    if (musicCues.length) console.info("Musical rhythm, section and repeat cues", { jobId: job.id, cues: musicCues.length, tempos: [...new Set(musicCues.map((cue) => cue.tempoBpm).filter(Boolean))], repeatedSections: new Set(musicCues.map((cue) => cue.repetitionGroup).filter(Boolean)).size });
    // Relative audio-energy peaks add timing evidence; the scan does not identify the source of a sound.
    const audioCues = asset?.objectKey
      ? await audioCuesFor(asset.objectKey, getLocalObjectPath(asset.objectKey)).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("Audio energy scan unavailable; using the other clip-selection evidence", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return [];
      })
      : [];
    if (audioCues.length) console.info("Audio energy peaks", { jobId: job.id, peaks: audioCues.length });
    // A local classifier labels only a bounded set of existing peaks; without its optional model, the search is unchanged.
    const audioEvents = !musicMode && asset?.objectKey && audioCues.length
      ? await audioEventsFor(asset.objectKey, getLocalObjectPath(asset.objectKey), audioCues).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.info("Audio event classification unavailable; using energy peaks only", { jobId: job.id, detail: error instanceof Error ? error.message : "unknown" });
        return [];
      })
      : [];
    if (audioEvents.length) console.info("Audio event classes", { jobId: job.id, windows: new Set(audioEvents.map((event) => event.peakSeconds)).size, labels: [...new Set(audioEvents.map((event) => event.label))] });
    // Sports broadcasts: when the score changes and where the replays are, read from the scoreboard on the keyframes
    // of the whole match (lib/video/sports-moments). They point the AI at the goals and keep it off the replays.
    const looksLikeSport = !musicMode && !isKickStream && (kingLeagueMode || clipRequest.layout === "motion" || Boolean(identifySportsProfile([sourceTitle, transcriptOverview, clipRequest.focus].filter(Boolean).join(" "))));
    const sportsMoments = looksLikeSport && asset?.objectKey && asset.durationSeconds && process.env.CLIPS_SPORTS_MOMENTS !== "false"
      ? await sportsMomentsFor(asset.objectKey, getLocalObjectPath(asset.objectKey), asset.durationSeconds).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("Sports moments scan unavailable; using the transcript and audio only", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      })
      : null;
    if (sportsMoments) console.info("Sports broadcast moments", { jobId: job.id, scoreboard: sportsMoments.scoreboardFound, scoreChanges: sportsMoments.scoreChanges.map((t) => Math.round(t)), replays: sportsMoments.replays.length });
    // What worked (and did not) in this creator's published clips guides the new search.
    // Beyond the ratings, the clips the creator approved or discarded in the review also teach the search, those of the same
    // channel first (lib/clips/creator-taste). Off with CLIPS_TASTE_LEARNING=false: then only the rated clips are used.
    const tasteLearning = process.env.CLIPS_TASTE_LEARNING !== "false";
    const rated = await db.select({ title: clips.title, hook: clips.hook, reason: clips.reason, excerpt: clips.excerpt, start: clips.startSeconds, end: clips.endSeconds, performance: clips.performance, reviewStatus: clips.reviewStatus, assetId: clips.assetId, channelId: projects.channelId })
      .from(clips).innerJoin(projects, eq(projects.id, clips.projectId))
      .where(and(eq(clips.ownerId, job.ownerId), tasteLearning ? or(isNotNull(clips.performance), ne(clips.reviewStatus, "pending")) : isNotNull(clips.performance)))
      .orderBy(desc(clips.updatedAt)).limit(tasteLearning ? 120 : 60);
    const [thisProject] = tasteLearning ? await db.select({ channelId: projects.channelId }).from(projects).where(eq(projects.id, job.projectId)).limit(1) : [];
    const toResult = (row: (typeof rated)[number]): CreatorResult => ({ title: row.title, hook: row.hook, reason: row.reason, seconds: row.end - row.start, rating: row.performance!.rating, ...(row.performance!.views !== undefined ? { views: row.performance!.views } : {}) });
    const creatorResults = tasteLearning
      // Reviews of this very video are the clips it already has: they are not examples of taste, so only ratings count there.
      ? buildCreatorResults(rated.filter((row) => row.performance || row.assetId !== job.assetId).map((row) => ({ ...row, excerpt: row.excerpt })), { channelId: thisProject?.channelId ?? null })
      : [
        ...rated.filter((row) => row.performance?.rating === "great").sort((a, b) => (b.performance?.views ?? 0) - (a.performance?.views ?? 0)).slice(0, 6),
        ...rated.filter((row) => row.performance?.rating === "poor").slice(0, 4),
      ].map(toResult);
    // What the YouTube audience replayed the most (saved when the link was imported): real viewer data, when it exists.
    const heatmap = await loadHeatmap(job.assetId).catch(() => []);
    const replay = replayCues(heatmap);
    // What viewers point at in the YouTube comments ("3:45 jajaja"), saved at import (lib/clips/comment-moments).
    const commentCues = await loadCommentMoments(job.assetId).catch(() => []);
    if (commentCues.length) console.info("Moments cited in the comments", { jobId: job.id, moments: commentCues.length });
    if (replay.length) console.info("Most-replayed moments of the video", { jobId: job.id, cues: replay.length, strongest: replay.reduce((best, cue) => (cue.strength > best.strength ? cue : best)).strength });
    const clipContext = {
      fillRequestedCount: clipRequest.selectionPolicy === "quantity",
      sourceTitle,
      transcriptOverview,
      transcriptLanguage: transcript.language,
      ...(movieHighlightsMode && clipRequest.movieHighlightTypes?.length ? { movieHighlightTypes: clipRequest.movieHighlightTypes } : {}),
      ...(movieHighlightsMode && clipRequest.movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: true } : {}),
      ...(visualActionCues?.length ? { visualActionCues } : {}),
      ...(replay.length ? { replayCues: replay } : {}),
      ...(commentCues.length ? { commentMoments: commentCues } : {}),
      ...(audioCues.length ? { audioCues } : {}),
      ...(musicCues.length ? { musicCues } : {}),
      ...(audioEvents.length ? { audioEvents } : {}),
      ...(sportsMoments && (sportsMoments.scoreChanges.length || sportsMoments.replays.length) ? { sportsMoments: { scoreChanges: sportsMoments.scoreChanges, replays: sportsMoments.replays } } : {}),
      ...(creatorResults.length ? { creatorResults } : {}),
    };
    const clipDurations = clipDurationPreset(clipRequest, clipContext);
    // "Buscar más clips": the moments this video already has clips for, so the new search looks for other ones.
    const existing: ExistingClip[] = movieHighlightsMode
      ? (await db.select({ start: clips.startSeconds, end: clips.endSeconds, title: clips.title, renderOptions: clips.renderOptions }).from(clips)
        .where(and(eq(clips.assetId, job.assetId), eq(clips.ownerId, job.ownerId))).orderBy(asc(clips.startSeconds)))
        .filter((clip) => clip.renderOptions?.contentMode === "movie_highlights")
        .map(({ start, end, title }) => ({ start, end, title }))
      : await db.select({ start: clips.startSeconds, end: clips.endSeconds, title: clips.title }).from(clips)
        .where(and(eq(clips.assetId, job.assetId), eq(clips.ownerId, job.ownerId))).orderBy(asc(clips.startSeconds));
    // Older RUNIT passes could only choose long transcript windows, which joined several collisions.
    // Let a new short-form pass recut those broad clips while still avoiding duplicates of concise rounds.
    const existingForSearch = sportsProfile?.sport === "collision-sport"
      ? existing.filter((clip) => clip.end - clip.start <= 30)
      : existing;
    // Show that the visual scan is complete and selection is waiting on the chosen AI provider.
    await db.update(videoJobs).set({ progress: 25, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    // A wider first list gives the reviewer enough alternatives to rank while still filling every requested slot.
    // Off with CLIPS_JUDGE=false: the proposer scores alone rank the candidates.
    const judging = process.env.CLIPS_JUDGE !== "false" && clipRequest.maxClips >= 2;
    const poolRequest = judging ? { ...clipRequest, maxClips: Math.min(30, Math.max(clipRequest.maxClips + 3, clipRequest.maxClips * 2)) } : clipRequest;
    const discoveryContext = judging ? { ...clipContext, candidatePool: true } : clipContext;
    const candidates = visualActionOnly || musicSignalOnly || kickGtaviVisualOnly ? [] : await runClipAi((candidate) => proposeClips(candidate, segments, transcript.language, poolRequest, {
      onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label),
      onPart: (done, total) => db.update(videoJobs).set({ progress: 15 + Math.floor((done / total) * 65), errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped)).then(() => undefined),
    }, existingForSearch, discoveryContext));
    if (visualActionOnly || musicSignalOnly || kickGtaviVisualOnly) console.info(musicSignalOnly ? "Music clip search has no timed transcript; using measured song-energy sections" : kickGtaviVisualOnly ? "GTA VI Kick search has no timed transcript; using bounded visual event discovery" : "Action clip search has no timed transcript; using measured audiovisual events", { jobId: job.id });
    let candidatesProposed = candidates.length;
    const initialCandidateRanges: ExistingClip[] = candidates
      .filter((candidate) => Number.isFinite(candidate.start_seconds) && Number.isFinite(candidate.end_seconds) && candidate.end_seconds > candidate.start_seconds)
      .map((candidate) => ({ start: candidate.start_seconds, end: candidate.end_seconds, title: candidate.title }));
    await db.update(videoJobs).set({ progress: 85, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    // Cuts follow word timings only when they are precise (Deepgram); Whisper words drift and can come out of order,
    // while its punctuated segments are reliable, so Whisper transcripts are cut at segment boundaries.
    const transcriptTimes = { segments, words: transcript.provider === "deepgram" ? transcript.timedWords ?? null : null };
    // When a transcript-led pass misses an event, strong replay, audio or corroborated visual evidence can start a second
    // search. A bounded movement scan gives that search timing evidence; the signal-only fallback excludes uncorroborated
    // motion for ordinary conversation, so a talking video is not filled with clips of whatever moves.
    const rescueProfile = musicMode ? null : identifySportsProfile([sourceTitle, transcriptOverview, clipRequest.focus].filter(Boolean).join(" "));
    const spokenWords = segments.reduce((sum, segment) => sum + segment.text.trim().split(/\s+/).filter(Boolean).length, 0);
    const wordsPerMinute = asset?.durationSeconds ? spokenWords / (asset.durationSeconds / 60) : null;
    const actionLike = clipRequest.layout === "motion" || kickGtaviMode
      || ((clipRequest.autoLayout === true || jobOptions.autoRecommend === true) && (Boolean(rescueProfile) || (wordsPerMinute !== null && wordsPerMinute < 40)));
    let rescueCues = visualActionCues;
    let actionContext: ClipContext = clipContext;
    let rescueReady: boolean | null = null;
    // The movement of the video, measured only when the rescue is needed (the motion mode measured it from the start).
    const canRescue = async () => {
      if (rescueReady !== null) return rescueReady;
      if ((isKickStream && !kickGtaviMode) || process.env.CLIPS_SIGNAL_FALLBACK === "false") return (rescueReady = false);
      if (kickGtaviMode && (!asset || (!asset.hasVideo && !asset.mediaType.startsWith("video/")) || (!(rescueCues?.length) && !audioCues.length && !replay.length))) return (rescueReady = false);
      if (musicMode) return (rescueReady = musicCues.length > 0);
      const strongReplay = replay.some((cue) => cue.strength >= 75);
      const strongAudio = audioCues.some((cue) => cue.excessDb >= 10);
      const corroboratedVisual = (rescueCues ?? []).some((cue) =>
        audioCues.some((audio) => Math.abs(audio.peakSeconds - cue.peakSeconds) <= 4)
        || replay.some((item) => cue.peakSeconds >= item.startSeconds - 1 && cue.peakSeconds <= item.endSeconds + 1),
      );
      if (!actionLike && !strongReplay && !strongAudio && !corroboratedVisual) return (rescueReady = false);
      if (!rescueCues?.length && asset?.hasVideo && asset.objectKey && asset.durationSeconds) {
        await db.update(videoJobs).set({ progress: 87, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
        rescueCues = await sampleSparseVisualActionCues(getLocalObjectPath(asset.objectKey), 0, asset.durationSeconds, 24).catch((error: unknown) => {
          if (isCancelled()) throw error;
          console.warn("Movement scan for the rescue unavailable", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
          return [];
        });
        console.info("Movement measured for the rescue", { jobId: job.id, cues: rescueCues.length, wordsPerMinute: wordsPerMinute === null ? null : Math.round(wordsPerMinute) });
      }
      rescueReady = Boolean(actionLike || strongReplay || strongAudio || corroboratedVisual);
      if (rescueCues?.length) actionContext = { ...clipContext, visualActionCues: rescueCues };
      return rescueReady;
    };
    // Clips picked from what was measured (not from the words): the text-based checks below do not apply to them.
    let visualPicked = false;
    let cueFirstAttempted = false;
    // Besides replay, loudness, movement and pace, the signals also read the audience reaction the audio classifier heard
    // (laughter, applause…) and how strong each clip's first sentence is (lib/clips/signals). Off with CLIPS_SIGNALS_PLUS=false.
    const signalExtras = process.env.CLIPS_SIGNALS_PLUS === "false" ? {} : { audioEvents, plus: true };
    let reviewedCandidateRanges: ExistingClip[] = [];
    let candidateReviewCount = 0;
    const cueFirstSearch = async () => {
      if (cueFirstAttempted) return [];
      cueFirstAttempted = true;
      if (visualActionOnly || musicSignalOnly || kickGtaviVisualOnly) return [];
      // RUNIT rounds are found from measured peaks (and trimmed to one round each), since speech is not their main evidence.
      if (rescueProfile?.sport === "collision-sport") return [];
      const cueFirstContext = { ...actionContext, ...(judging ? { candidatePool: true } : {}), cueFirst: true };
      const found = await runClipAi((candidate) => proposeClips(candidate, segments, transcript.language, poolRequest, {
        onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label),
      }, existingForSearch, cueFirstContext)).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("Cue-first search unavailable", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return [];
      });
      // The initial reviewer uses transcript plus measured cues; the independent reviewer checks that choice below.
      const picked = normalizeCandidates(found, transcriptTimes, poolRequest, asset?.durationSeconds ?? null, cueFirstContext, { minScore: clipSelectionScoreFloor(clipRequest, judging) })
        .slice(0, clipRequest.maxClips).map((clip, index) => ({ ...clip, rank: index + 1 }));
      candidatesProposed += found.length;
      candidateReviewCount += picked.length;
      console.info("Search repeated from the movement cues", { jobId: job.id, proposed: found.length, kept: picked.length });
      return picked;
    };
    let selected = normalizeCandidates(candidates, transcriptTimes, poolRequest, asset?.durationSeconds ?? null, discoveryContext)
      .slice(0, judging ? poolRequest.maxClips : clipRequest.maxClips);
    candidateReviewCount += selected.length;
    let fromSignals = false;
    const kickGtaviSignalSearch = async (limit: number, avoid: ExistingClip[]) => {
      if (!kickGtaviMode || limit < 1 || !asset?.objectKey || !asset.durationSeconds || (!asset.hasVideo && !asset.mediaType.startsWith("video/")) || !supportsImages(activeAi)) return [];
      const boundedLimit = Math.min(8, limit);
      const request = { ...clipRequest, maxClips: boundedLimit };
      const avoidRanges = [...existingForSearch, ...initialCandidateRanges, ...reviewedCandidateRanges, ...avoid]
        .filter((candidate, index, all) => all.findIndex((other) => other.start === candidate.start && other.end === candidate.end) === index);
      const signalCandidates = await clipsFromSignals({
        context: { ...clipContext, transcriptLanguage: transcript.language },
        request,
        segments,
        mediaDuration: asset.durationSeconds,
        collision: false,
        allowVisualOnly: true,
        allowAudioOnly: true,
        existing: avoidRanges,
      });
      if (!signalCandidates.length) return [];
      const visualCandidates = signalCandidates.map((clip, index) => ({
        number: index + 1,
        title: clip.title,
        hook: clip.hook,
        reason: clip.reason,
        score: clip.score,
        seconds: clip.endSeconds - clip.startSeconds,
        excerpt: clip.excerpt,
        signals: [],
        startSeconds: clip.startSeconds,
        endSeconds: clip.endSeconds,
      }));
      const reviews = await runClipAi((candidate) => describeKickGameMomentsWithFrames(candidate, getLocalObjectPath(asset.objectKey!), visualCandidates, {
        sourceTitle,
        language: transcript.language,
        visual: visualActionCues,
        audio: audioCues,
        replay,
      })).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("GTA VI visual event review unavailable; keeping the existing Kick results", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      const verified = signalCandidates.map((clip, index) => {
        const review = reviews?.get(index + 1);
        if (!review) return { ...clip, score: Math.max(0, clip.score - 12) };
        return {
          ...clip,
          title: review.title || clip.title,
          hook: review.hook || clip.hook,
          reason: `GTA VI · ${review.reason || clip.reason}`,
          rank: index + 1,
          // Visual confidence changes rank, never eligibility.
          score: review.eligible ? Math.max(clip.score, Math.round(70 + review.confidence * 0.1)) : Math.min(clip.score, review.confidence),
        };
      });
      candidatesProposed += signalCandidates.length;
      candidateReviewCount += signalCandidates.length;
      console.info("GTA VI gameplay candidates checked against source frames", { jobId: job.id, proposed: signalCandidates.length, visuallyConfirmed: verified.length });
      return verified;
    };
    const kickNormalSignalSearch = async (limit: number, avoid: ExistingClip[]) => {
      if (!kickNormalMode || process.env.CLIPS_SIGNAL_FALLBACK === "false" || limit < 1 || !asset?.objectKey || !asset.durationSeconds || (!asset.hasVideo && !asset.mediaType.startsWith("video/")) || !supportsImages(activeAi)) return [];
      if (!visualActionCues?.length && !audioCues.length && !replay.length) return [];
      const boundedLimit = Math.min(8, limit);
      const request = { ...clipRequest, maxClips: boundedLimit };
      const avoidRanges = [...existingForSearch, ...initialCandidateRanges, ...reviewedCandidateRanges, ...avoid]
        .filter((candidate, index, all) => all.findIndex((other) => other.start === candidate.start && other.end === candidate.end) === index);
      const signalCandidates = await clipsFromSignals({
        context: { ...clipContext, transcriptLanguage: transcript.language },
        request,
        segments,
        mediaDuration: asset.durationSeconds,
        collision: false,
        allowVisualOnly: true,
        allowAudioOnly: true,
        existing: avoidRanges,
      });
      if (!signalCandidates.length) return [];
      const visualCandidates = signalCandidates.map((clip, index) => ({
        number: index + 1,
        title: clip.title,
        hook: clip.hook,
        reason: clip.reason,
        score: clip.score,
        seconds: clip.endSeconds - clip.startSeconds,
        excerpt: clip.excerpt,
        signals: [],
        startSeconds: clip.startSeconds,
        endSeconds: clip.endSeconds,
      }));
      const reviews = await runClipAi((candidate) => describeKickStreamMomentsWithFrames(candidate, getLocalObjectPath(asset.objectKey!), visualCandidates, {
        sourceTitle,
        language: transcript.language,
        visual: visualActionCues,
        audio: audioCues,
        replay,
      })).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("Normal Kick visual event review unavailable; keeping the existing results", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return null;
      });
      const verified = signalCandidates.map((clip, index) => {
        const review = reviews?.get(index + 1);
        if (!review) return { ...clip, score: Math.max(0, clip.score - 12) };
        return {
          ...clip,
          title: review.title || clip.title,
          hook: review.hook || clip.hook,
          reason: `Streamer Kick · ${review.momentType}: ${review.reason || clip.reason}`,
          rank: index + 1,
          // Visual confidence changes rank, never eligibility.
          score: review.eligible ? Math.max(clip.score, Math.round(70 + review.confidence * 0.1)) : Math.min(clip.score, review.confidence),
        };
      });
      candidatesProposed += signalCandidates.length;
      candidateReviewCount += signalCandidates.length;
      console.info("Normal Kick supplemental candidates checked against source frames", { jobId: job.id, proposed: signalCandidates.length, visuallyConfirmed: verified.length });
      return verified;
    };
    if (!selected.length && await canRescue()) {
      selected = await cueFirstSearch();
      visualPicked = selected.length > 0;
    }
    const prepareReviewCuts = (clips: typeof selected) => prepareTranscriptCutsForReview(clips, {
      segments,
      words: transcriptTimes.words,
      minSeconds: clipDurations.min,
      maxSeconds: clipDurations.max,
      mediaDuration: asset?.durationSeconds ?? null,
      layout: clipRequest.layout,
      contentMode: clipRequest.contentMode,
      enabled: !visualPicked && !musicMode && sportsProfile?.sport !== "collision-sport",
      standaloneEnabled: process.env.CLIPS_STANDALONE_CHECK !== "false",
      openingEnabled: process.env.CLIPS_OPENING_CHECK !== "false",
      openingPickEnabled: process.env.CLIPS_OPENING_PICK !== "false",
      endingEnabled: process.env.CLIPS_ENDING_CHECK !== "false",
    });
    const prepareModeRangesForReview = (clips: typeof selected) => {
      let prepared = prepareReviewCuts(clips);
      const actionVideoEnd = asset?.durationSeconds ?? null;
      if (clipRequest.layout === "motion" && !isKickStream && prepared.length && visualActionCues?.length && actionVideoEnd !== null) {
        const before = prepared;
        prepared = prepared.map((clip) => {
          const maxDuration = clipDurations.max + 8;
          const nextStart = actionSetupStart(clip, visualActionCues, {
            maxDuration,
            previousClipEnds: before.filter((other) => other !== clip && other.endSeconds <= clip.startSeconds).map((other) => other.endSeconds),
            replays: sportsMoments?.replays ?? [],
          });
          const withSetup = nextStart < clip.startSeconds ? { ...clip, startSeconds: nextStart } : clip;
          const nextEnd = actionFollowThroughEnd(withSetup, visualActionCues, {
            videoEnd: actionVideoEnd,
            maxDuration,
            nextClipStarts: before.filter((other) => other !== clip).map((other) => other.startSeconds),
            replays: sportsMoments?.replays ?? [],
          });
          if (nextStart >= clip.startSeconds && nextEnd <= clip.endSeconds) return clip;
          const teaser = clip.teaser ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start: nextStart, end: nextEnd }) : null;
          return { ...clip, startSeconds: nextStart, endSeconds: nextEnd, excerpt: excerptFor(segments, nextStart, nextEnd), teaser };
        });
      }
      if (looksLikeSport && prepared.length && (sportsMoments?.scoreChanges.length || audioCues.length)) {
        prepared = prepared.map((clip) => {
          const end = celebrationEnd(clip, { scoreChanges: sportsMoments?.scoreChanges ?? [], peaks: audioCues, replays: sportsMoments?.replays ?? [] }, { maxDuration: kingLeagueMode ? 60 : clipDurations.max + 8, videoEnd: asset?.durationSeconds ?? clip.endSeconds });
          if (end <= clip.endSeconds) return clip;
          const teaser = clip.teaser ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start: clip.startSeconds, end }) : null;
          return { ...clip, endSeconds: end, excerpt: excerptFor(segments, clip.startSeconds, end), teaser };
        });
      }
      return prepared;
    };
    // The reviewer sees the mode-specific edit: completed dialogue, action with its setup/follow-through, or a sports
    // result with its immediate celebration. Scene-led modes keep their own natural cadence.
    selected = prepareModeRangesForReview(selected);
    if (judging && selected.length) {
      // The second reviewer checks transcript-led and cue-first candidates against measured evidence. When the selected
      // model accepts images, a bounded visual review adds real frame evidence without touching camera tracking.
      const pool = selected;
      reviewedCandidateRanges = pool.map((clip) => ({ start: clip.startSeconds, end: clip.endSeconds, title: clip.title }));
      const neutralSignals = { replay: null, audio: null, motion: null, pace: null };
      const signals = pool.map((clip) => musicMode ? neutralSignals : clipSignals({ start: clip.startSeconds, end: clip.endSeconds }, { heatmap, audioCues, visualActionCues, segments, words: transcriptTimes.words, ...signalExtras }));
      const reviewInputs = pool.map((clip, index) => ({
        number: index + 1, title: clip.title, hook: clip.hook, reason: clip.reason, score: clip.score, seconds: clip.endSeconds - clip.startSeconds, excerpt: clip.excerpt,
        signals: [
          ...signalScore(signals[index]).evidence,
          ...musicCues.filter((cue) => cue.peakSeconds >= clip.startSeconds && cue.peakSeconds <= clip.endSeconds).slice(0, 3)
            .map((cue) => `a sustained music-energy cue is near ${Math.round(cue.peakSeconds)} s (intensity ${cue.energy}/100); it indicates timing only`),
          ...audioEvents.filter((event) => event.peakSeconds >= clip.startSeconds && event.peakSeconds <= clip.endSeconds)
            .map((event) => `the audio classifier suggests ${event.label} near ${Math.round(event.peakSeconds)} s (${Math.round(event.confidence * 100)}%); verify it against the words and frames`),
        ],
        startSeconds: clip.startSeconds, endSeconds: clip.endSeconds,
      }));
      await db.update(videoJobs).set({ progress: 86, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const judgeContext = { fillRequestedCount: clipRequest.selectionPolicy === "quantity", sourceTitle, videoOverview: transcriptOverview, language: transcript.language, focus: clipRequest.focus, layout: clipRequest.layout, contentMode: clipRequest.contentMode, editorialProfile: clipRequest.editorialProfile, kickStreamerProfile: clipRequest.kickStreamerProfile, strictSelection: clipRequest.strictSelection, ...(movieHighlightsMode ? { ...(clipRequest.movieHighlightTypes?.length ? { movieHighlightTypes: clipRequest.movieHighlightTypes } : {}), ...(clipRequest.movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: true } : {}) } : {}), creatorResults };
      const textVerdicts = await runClipAi((candidate) => judgeClips(candidate, reviewInputs, judgeContext, { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) }))
        .catch((error: unknown) => {
          if (isCancelled()) throw error;
          console.warn("Second reviewer unavailable; keeping the first pass scores", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
          return null;
        });
      const visualVerdicts = asset?.hasVideo && asset.objectKey && !musicMode
        ? await judgeClipsWithFrames(activeAi, getLocalObjectPath(asset.objectKey), reviewInputs.slice(0, Math.min(10, Math.max(6, clipRequest.maxClips))), judgeContext, { visual: visualActionCues, audio: audioCues, replay })
          .catch((error: unknown) => {
            if (isCancelled()) throw error;
            console.info("Visual clip review unavailable; keeping measured-signal review", { jobId: job.id, detail: error instanceof Error ? error.message : "unknown" });
            return null;
          })
        : null;
      const verdicts = new Map(textVerdicts ?? []);
      for (const [number, visual] of visualVerdicts ?? []) {
        const text = verdicts.get(number);
        // Frames are supporting evidence only: if the text judge is unavailable or omits a candidate,
        // a visual-only score must not veto a clip whose transcript-led proposal already passed.
        if (!text) continue;
        verdicts.set(number, mergeVisualVerdict(text, visual, judgeContext));
      }
      throwIfCancelled();
      // The log above promises to keep proposer scores if the independent text judge failed. In that
      // failure case, neither a visual-only verdict nor a signal adjustment may silently overrule them.
      let rankedReviewPool = textVerdicts?.size
        ? rankPool(pool, verdicts.size ? verdicts : null, signals, { limit: pool.length, minScore: clipSelectionScoreFloor(clipRequest), layout: clipRequest.layout, contentMode: clipRequest.contentMode, editorialProfile: clipRequest.editorialProfile, kickStreamerProfile: clipRequest.kickStreamerProfile, fillRequestedCount: clipRequest.selectionPolicy === "quantity" })
        : null;
      // Head-to-head comparison of the finalists (lib/clips/pairwise): only among candidates that already passed, so
      // the number of clips stays the same; it decides their order and which ones fill the requested slots.
      // Off with CLIPS_PAIRWISE=false; on any failure the reviewer's order stays.
      if (rankedReviewPool && rankedReviewPool.length >= 2 && process.env.CLIPS_PAIRWISE !== "false" && resolveModeProfile(clipRequest).reorders) {
        const count = Math.min(MAX_FINALISTS, rankedReviewPool.length, Math.max(clipRequest.maxClips + 3, 4));
        const profile = resolveModeProfile(clipRequest);
        const sourceForProbe = asset?.objectKey && (asset.hasVideo !== false) && process.env.CLIPS_FRAMING_PROBE !== "false" ? getLocalObjectPath(asset.objectKey) : null;
        const finalists: Finalist[] = [];
        for (const [index, clip] of rankedReviewPool.slice(0, count).entries()) {
          throwIfCancelled();
          // The measured evidence the reviewer saw, plus the exchange, the pause before the payoff and, where the mode
          // needs a face, how the moment looks in vertical (a 6-second face scan of its middle; lib/clips/viral-signals).
          const poolIndex = pool.findIndex((item) => item.startSeconds === clip.startSeconds && item.endSeconds === clip.endSeconds);
          const range = { start: clip.startSeconds, end: clip.endSeconds };
          const middle = (range.start + range.end) / 2;
          const probe = sourceForProbe && ["speaker", "street", "webcam", "gesture", "singer"].includes(profile.framing)
            ? await scanClip(sourceForProbe, Math.max(range.start, middle - 3), Math.min(range.end, middle + 3), { faces: true, voice: false }).catch(() => null)
            : null;
          const framing = probe ? framabilityEvidence(profile.framing, probe.faces) : null;
          const evidence = [
            ...(poolIndex >= 0 ? signalScore(signals[poolIndex]).evidence : []),
            turnTakingEvidence(range, segments),
            pauseBeforePayoffEvidence(range, segments, transcriptTimes.words),
            framing?.evidence ?? null,
            ...commentMomentsIn(commentCues, range).slice(0, 1).map((moment) => `viewers cite this moment in the YouTube comments (${moment.mentions} mentions, ${moment.likes} likes)`),
          ].filter((item): item is string => Boolean(item));
          finalists.push({ number: index + 1, title: clip.title, hook: clip.hook, seconds: clip.endSeconds - clip.startSeconds, excerpt: clip.excerpt, pattern: clip.viralPattern ?? null, evidence });
        }
        const order = await runClipAi((candidate) => comparePairwise(candidate, finalists, clipRequest, { sourceTitle, language: transcript.language }, { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) }))
          .catch((error: unknown) => {
            if (isCancelled()) throw error;
            console.warn("Pairwise comparison unavailable; keeping the reviewer's order", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
            return null;
          });
        if (order) {
          rankedReviewPool = applyPairwiseOrder(rankedReviewPool, order);
          console.info("Finalists compared head to head", { jobId: job.id, finalists: count, order });
        }
      }
      selected = rankedReviewPool
        ? rankedReviewPool.slice(0, clipRequest.maxClips).map((clip, index) => ({ ...clip, rank: index + 1 }))
        : pool.sort((a, b) => b.score - a.score)
          .slice(0, clipRequest.maxClips)
          .map((clip, index) => ({ ...clip, rank: index + 1 }));
      const reviewScores = rankedReviewPool ? pool.map((clip, index) => {
        const final = rankedReviewPool.find((item) => item.startSeconds === clip.startSeconds && item.endSeconds === clip.endSeconds);
        const text = textVerdicts?.get(index + 1);
        const visual = visualVerdicts?.get(index + 1);
        const combined = verdicts.get(index + 1);
        return {
          atSeconds: Math.round(clip.startSeconds),
          proposed: clip.score,
          textReview: text ? judgeScore(text, judgeContext) : null,
          visualReview: visual ? judgeScore(visual, judgeContext) : null,
          final: final?.score ?? null,
          repeatedAs: combined?.repeats ?? null,
          kept: Boolean(final),
        };
      }) : [];
      console.info("Second review of the clips", { jobId: job.id, candidates: pool.length, reviewed: verdicts.size, visualReviewed: visualVerdicts?.size ?? 0, kept: selected.length, scores: selected.map((clip) => clip.score), reviewScores, signals: { replay: signals.filter((item) => item.replay !== null).length, loud: signals.filter((item) => (item.audio ?? 0) >= 0.65).length } });
    }
    if (!selected.length && !visualPicked && !cueFirstAttempted && await canRescue()) {
      // The review threw out everything the first search found: the same search from the movement cues, without that review.
      selected = await cueFirstSearch();
      visualPicked = selected.length > 0;
    }
    // If the first pass and its reviewer leave empty slots, make one complementary search. It
    // preserves the highest-ranked clips and fills the remaining slots from other parts of the source.
    // This complementary pass also runs for collision sports so a low score or incomplete first pass cannot leave slots empty.
    const missingBeforeRefill = Math.max(0, clipRequest.maxClips - selected.length);
    if (missingBeforeRefill > 0 && segments.length > 0) {
      const refillRequest = {
        ...clipRequest,
        maxClips: Math.min(30, Math.max(missingBeforeRefill + 3, missingBeforeRefill * 2)),
      };
      const semanticAvoid = [...existingForSearch, ...initialCandidateRanges, ...reviewedCandidateRanges,
        ...selected.map((clip) => ({ start: clip.startSeconds, end: clip.endSeconds, title: clip.title }))]
        .filter((candidate, index, all) => all.findIndex((other) => other.start === candidate.start && other.end === candidate.end) === index);
      const refillContext = { ...clipContext, ...(judging ? { candidatePool: true } : {}), semanticRescue: true };
      await db.update(videoJobs).set({ progress: 87, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const found = await runClipAi((candidate) => proposeClips(candidate, segments, transcript.language, refillRequest, {
        onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label),
      }, semanticAvoid, refillContext)).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("Complementary clip search unavailable", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return [];
      });
      candidatesProposed += found.length;
      const supplementalPool = prepareModeRangesForReview(dropRepeatedClips(
        normalizeCandidates(found, transcriptTimes, refillRequest, asset?.durationSeconds ?? null, refillContext),
        semanticAvoid,
        0.3,
      ));
      candidateReviewCount += supplementalPool.length;
      const neutralSignals = { replay: null, audio: null, motion: null, pace: null };
      const supplementalSignals = supplementalPool.map((clip) => musicMode ? neutralSignals : clipSignals(
        { start: clip.startSeconds, end: clip.endSeconds },
        { heatmap, audioCues, visualActionCues, segments, words: transcriptTimes.words, ...signalExtras },
      ));
      let additions = supplementalPool
        .sort((a, b) => b.score - a.score)
        .slice(0, missingBeforeRefill);
      let supplementalReviewScores: Array<{ atSeconds: number; proposed: number; textReview: number | null; final: number | null; repeatedAs: number | null; kept: boolean }> = [];
      if (judging && supplementalPool.length) {
        const reviewInputs = supplementalPool.map((clip, index) => ({
          number: index + 1,
          title: clip.title,
          hook: clip.hook,
          reason: clip.reason,
          score: clip.score,
          seconds: clip.endSeconds - clip.startSeconds,
          excerpt: clip.excerpt,
          signals: [
            ...signalScore(supplementalSignals[index]).evidence,
          ...musicCues.filter((cue) => cue.peakSeconds >= clip.startSeconds && cue.peakSeconds <= clip.endSeconds).slice(0, 3)
            .map((cue) => `a sustained music-energy cue is near ${Math.round(cue.peakSeconds)} s (intensity ${cue.energy}/100); it indicates timing only`),
            ...audioEvents.filter((event) => event.peakSeconds >= clip.startSeconds && event.peakSeconds <= clip.endSeconds)
              .map((event) => `the audio classifier suggests ${event.label} near ${Math.round(event.peakSeconds)} s (${Math.round(event.confidence * 100)}%); verify it against the words and frames`),
          ],
          startSeconds: clip.startSeconds,
          endSeconds: clip.endSeconds,
        }));
        const supplementalVerdicts = await runClipAi((candidate) => judgeClips(candidate, reviewInputs, {
          fillRequestedCount: clipRequest.selectionPolicy === "quantity",
          sourceTitle,
          videoOverview: transcriptOverview,
          language: transcript.language,
          focus: clipRequest.focus,
          editorialProfile: clipRequest.editorialProfile, kickStreamerProfile: clipRequest.kickStreamerProfile,
          strictSelection: clipRequest.strictSelection,
          contentMode: clipRequest.contentMode,
          ...(movieHighlightsMode ? { ...(clipRequest.movieHighlightTypes?.length ? { movieHighlightTypes: clipRequest.movieHighlightTypes } : {}), ...(clipRequest.movieHighlightSpoilerSafe ? { movieHighlightSpoilerSafe: true } : {}) } : {}),
          creatorResults,
        }, { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) })).catch((error: unknown) => {
          if (isCancelled()) throw error;
          console.warn("Complementary clip review unavailable; retaining candidate scores for ranking", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
          return null;
        });
        if (supplementalVerdicts?.size) {
          const ranked = rankPool(supplementalPool, supplementalVerdicts, supplementalSignals, { limit: supplementalPool.length, minScore: clipSelectionScoreFloor(clipRequest), layout: clipRequest.layout, contentMode: clipRequest.contentMode, editorialProfile: clipRequest.editorialProfile, kickStreamerProfile: clipRequest.kickStreamerProfile, fillRequestedCount: clipRequest.selectionPolicy === "quantity" });
          additions = ranked.slice(0, missingBeforeRefill).map((clip, index) => ({ ...clip, rank: index + 1 }));
          supplementalReviewScores = supplementalPool.map((clip, index) => {
            const final = ranked.find((item) => item.startSeconds === clip.startSeconds && item.endSeconds === clip.endSeconds);
            const verdict = supplementalVerdicts.get(index + 1);
            return {
              atSeconds: Math.round(clip.startSeconds),
              proposed: clip.score,
              textReview: verdict ? judgeScore(verdict, { layout: clipRequest.layout, contentMode: clipRequest.contentMode, editorialProfile: clipRequest.editorialProfile }) : null,
              final: final?.score ?? null,
              repeatedAs: verdict?.repeats ?? null,
              kept: Boolean(final),
            };
          });
        } else {
          additions = supplementalPool.sort((a, b) => b.score - a.score)
            .slice(0, missingBeforeRefill);
        }
      }
      const countBeforeRefill = selected.length;
      selected = appendClipBackfill(selected, additions, clipRequest.maxClips);
      console.info("Complementary search for unfilled clip slots", {
        jobId: job.id,
        requested: clipRequest.maxClips,
        before: countBeforeRefill,
        proposed: candidatesProposed,
        distinct: supplementalPool.length,
        added: selected.length - countBeforeRefill,
        total: selected.length,
        reviewScores: supplementalReviewScores,
      });
    }
    const strongReplay = replay.some((cue) => cue.strength >= 75);
    const signalFallbackAllowed = !kickGtaviMode && (musicMode || actionLike || Boolean(rescueProfile) || strongReplay);
    if (selected.length < clipRequest.maxClips && signalFallbackAllowed && await canRescue()) {
      const missing = clipRequest.maxClips - selected.length;
      const before = selected.length;
      const signalAvoid = [
        ...existingForSearch,
        ...selected.map((clip) => ({ start: clip.startSeconds, end: clip.endSeconds, title: clip.title })),
      ];
      const cutSource = asset?.objectKey ? getLocalObjectPath(asset.objectKey) : null;
      // In conversation mode, replay data can justify a replay-led rescue, but ordinary speech peaks and speaker
      // gestures cannot become clips by themselves. Keep the measured audio as backing evidence for real replays.
      const fallbackContext = musicMode || actionLike || rescueProfile
        ? actionContext
        : { ...actionContext, visualActionCues: undefined };
      const signalClips = await clipsFromSignals({
        context: fallbackContext, request: { ...clipRequest, maxClips: missing }, segments, mediaDuration: asset?.durationSeconds ?? null, collision: rescueProfile?.sport === "collision-sport", allowVisualOnly: actionLike || Boolean(rescueProfile), allowAudioOnly: actionLike || Boolean(rescueProfile) || musicMode, musicMode, existing: signalAvoid,
        // How the picture moves around each peak, so a clip is one round and does not run into a title card or the next one.
        ...(cutSource ? { traceBetween: (from: number, to: number) => traceRound(cutSource, from, to) } : {}),
      });
      selected = appendClipBackfill(selected, signalClips, clipRequest.maxClips);
      fromSignals = signalClips.length > 0;
      visualPicked = visualPicked || (before === 0 && fromSignals);
      console.info("Measured peaks used to fill clip slots", { jobId: job.id, requested: clipRequest.maxClips, before, proposed: signalClips.length, total: selected.length, starts: selected.map((clip) => Math.round(clip.startSeconds)) });
    }
    if (selected.length && !visualPicked && process.env.CLIPS_REFINE !== "false") {
      // Second pass: re-read each clip with the transcript around it so it ends where its hook is resolved.
      await db.update(videoJobs).set({ progress: 88, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const refined = await runClipAi((candidate) => refineClips(candidate, selected, segments, transcript.language, clipDurations, { onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label) }, { ...clipContext, focus: clipRequest.focus, layout: clipRequest.layout, contentMode: clipRequest.contentMode, editorialProfile: clipRequest.editorialProfile, strictSelection: clipRequest.strictSelection, ...(kickGtaviMode ? { kickStreamerProfile: "gtavi" as const } : kickCharlaMode ? { kickStreamerProfile: "charla" as const } : {}) }))
        .catch((error: unknown) => { console.error("Clip refinement failed; keeping first-pass ranges", { jobId: job.id, error: error instanceof Error ? error.message : String(error) }); return null; });
      // The model adjusts only in/out points and copy; the editorial score is not re-rated here.
      if (refined) selected = applyRefinements(selected, refined, transcriptTimes, clipRequest, asset?.durationSeconds ?? null, clipContext);
      selected = prepareReviewCuts(selected);
      // The refinement swallows its own errors (keeping first-pass ranges), so a stop by the user is checked here.
      throwIfCancelled();
    }
    // Even when told, a model may return a moment that is already a clip; such repeats are dropped here.
    const found = selected.length;
    if (existingForSearch.length) selected = dropRepeatedClips(selected, existingForSearch);
    if (found !== selected.length) console.info("Repeated clips dropped", { jobId: job.id, dropped: found - selected.length });
    // Quality mode must not reintroduce unreviewed candidates after its independent reviewer rejected the pools.
    // Quantity mode may use this last pass to fill remaining slots with the best distinct candidates available.
    if (clipRequest.selectionPolicy === "quantity" && selected.length < clipRequest.maxClips && segments.length > 0) {
      const missing = clipRequest.maxClips - selected.length;
      const refillRequest = { ...clipRequest, maxClips: Math.min(30, Math.max(missing + 2, missing * 2)) };
      const avoid = [
        ...existingForSearch,
        ...selected.map((clip) => ({ start: clip.startSeconds, end: clip.endSeconds, title: clip.title })),
      ];
      const refillContext = { ...clipContext, ...(judging ? { candidatePool: true } : {}), semanticRescue: true };
      await db.update(videoJobs).set({ progress: 89, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const foundForSlots = await runClipAi((candidate) => proposeClips(candidate, segments, transcript.language, refillRequest, {
        onWait: waitingNote(job.id, PROVIDERS[candidate.provider].label),
      }, avoid, refillContext)).catch((error: unknown) => {
        if (isCancelled()) throw error;
        console.warn("Final search for unfilled clip slots unavailable", { jobId: job.id, error: error instanceof Error ? error.message : String(error) });
        return [];
      });
      candidatesProposed += foundForSlots.length;
      const slotCandidates = normalizeCandidates(foundForSlots, transcriptTimes, refillRequest, asset?.durationSeconds ?? null, refillContext);
      const countBefore = selected.length;
      selected = appendClipBackfill(selected, slotCandidates, clipRequest.maxClips);
      console.info("Final search for unfilled clip slots", { jobId: job.id, requested: clipRequest.maxClips, before: countBefore, proposed: foundForSlots.length, added: selected.length - countBefore, total: selected.length });
    }
    // A clip that opens on "as I said before…" or on a "he/she" nobody has introduced cannot be understood on its own:
    // it starts a sentence or two earlier, where that is explained, or costs a few points (lib/clips/standalone).
    if (selected.length && !visualPicked && !musicMode && process.env.CLIPS_STANDALONE_CHECK !== "false" && sportsProfile?.sport !== "collision-sport") {
      const points = buildCutPoints(segments, transcriptTimes.words);
      const maxSeconds = clipDurationPreset(clipRequest, clipContext).max;
      const found = { moved: 0, penalized: 0 };
      selected = selected.map((clip) => {
        const check = standaloneCheck({ start: clip.startSeconds, end: clip.endSeconds }, { segments, words: transcriptTimes.words, points, maxSeconds });
        if (!check.problem) return clip;
        const start = check.newStart;
        // The new start must not run into the clip before it.
        if (start !== null && start < clip.startSeconds - 0.1 && !selected.some((other) => other !== clip && other.endSeconds > start && other.startSeconds < clip.startSeconds)) {
          found.moved += 1;
          const teaser = clip.teaser ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start, end: clip.endSeconds }) : null;
          return { ...clip, startSeconds: start, excerpt: excerptFor(segments, start, clip.endSeconds), teaser };
        }
        if (!check.penalty) return clip;
        found.penalized += 1;
        return { ...penalized(clip, check.penalty), reason: `${clip.reason.trim()} · Ojo: ${STANDALONE_NOTES[check.problem]}.`.slice(0, 500) };
      }).sort(byPriority).map((clip, index) => ({ ...clip, rank: index + 1 }));
      if (found.moved || found.penalized) console.info("Clips checked for standing on their own", { jobId: job.id, ...found });
    }
    // The first 3 seconds decide whether anyone stays: a lone greeting or filler, or silence before the first word, is
    // cut away; an opening that leans on what came before costs a couple of points (lib/clips/opening).
    // (Not for contact sports: their cut comes from the movement of the collision, not from the talk.)
    if (selected.length && !visualPicked && !musicMode && process.env.CLIPS_OPENING_CHECK !== "false" && sportsProfile?.sport !== "collision-sport") {
      const points = buildCutPoints(segments, transcriptTimes.words);
      const minSeconds = clipDurationPreset(clipRequest, clipContext).min;
      const found: Record<string, number> = {};
      selected = selected.map((clip) => {
        const check = openingCheck({ start: clip.startSeconds, end: clip.endSeconds }, { segments, words: transcriptTimes.words, points, minSeconds });
        if (!check.problem) return clip;
        const start = check.newStart;
        if (start !== null && start > clip.startSeconds + 0.1 && clip.endSeconds - start >= minSeconds - 0.01) {
          found[check.problem] = (found[check.problem] ?? 0) + 1;
          const teaser = clip.teaser ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start, end: clip.endSeconds }) : null;
          return { ...clip, startSeconds: start, excerpt: excerptFor(segments, start, clip.endSeconds), teaser };
        }
        if (!check.penalty) return clip;
        found[check.problem] = (found[check.problem] ?? 0) + 1;
        return { ...penalized(clip, check.penalty), reason: `${clip.reason.trim()} · Ojo: ${OPENING_NOTES[check.problem]}.`.slice(0, 500) };
      }).sort(byPriority).map((clip, index) => ({ ...clip, rank: index + 1 }));
      if (Object.keys(found).length) console.info("Clip openings checked", { jobId: job.id, ...found });
    }
    // A clip whose first sentence is weak while a clearly stronger one follows within seconds starts on the stronger one
    // (a question, a figure, a claim that clashes): only the start moves, never far, and only for a clear gain (lib/clips/opening-pick).
    if (selected.length && !visualPicked && !musicMode && process.env.CLIPS_OPENING_PICK !== "false" && sportsProfile?.sport !== "collision-sport") {
      const points = buildCutPoints(segments, transcriptTimes.words);
      const minSeconds = clipDurationPreset(clipRequest, clipContext).min;
      let moved = 0;
      selected = selected.map((clip) => {
        const pick = pickOpening({ start: clip.startSeconds, end: clip.endSeconds }, { segments, words: transcriptTimes.words, points, minSeconds });
        if (!pick) return clip;
        moved += 1;
        const teaser = clip.teaser ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start: pick.newStart, end: clip.endSeconds }) : null;
        return { ...clip, startSeconds: pick.newStart, excerpt: excerptFor(segments, pick.newStart, clip.endSeconds), teaser, reason: `${clip.reason.trim()} · Arranque: empieza en su frase más fuerte.`.slice(0, 500) };
      });
      if (moved) console.info("Clips started on their strongest sentence", { jobId: job.id, clips: moved });
    }
    // The ending decides whether the idea feels finished: a clip cut in the middle of a sentence, or one the next line
    // keeps going on, ends where the thought closes instead (up to 12 s on, or back to the last close); when nothing
    // closes nearby it costs a few points (lib/clips/ending). Off with CLIPS_ENDING_CHECK=false.
    if (selected.length && !visualPicked && !musicMode && process.env.CLIPS_ENDING_CHECK !== "false" && sportsProfile?.sport !== "collision-sport") {
      const preset = clipDurationPreset(clipRequest, clipContext);
      const found = { moved: 0, penalized: 0 };
      selected = selected.map((clip) => {
        const check = endingCheck({ start: clip.startSeconds, end: clip.endSeconds }, { segments, words: transcriptTimes.words, minSeconds: preset.min, maxSeconds: preset.max, mediaDuration: asset?.durationSeconds ?? null });
        if (!check.problem) return clip;
        const end = check.newEnd;
        const length = end === null ? 0 : end - clip.startSeconds;
        // A new end must keep the clip inside its length limits and not run into the next clip.
        const runsIntoAnother = end !== null && selected.some((other) => other !== clip && other.startSeconds > clip.startSeconds && other.startSeconds < end);
        if (end !== null && Math.abs(end - clip.endSeconds) > 0.05 && length >= preset.min * 0.9 && length <= preset.max + 0.5 && !runsIntoAnother) {
          found.moved += 1;
          const teaser = clip.teaser ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start: clip.startSeconds, end }) : null;
          return { ...clip, endSeconds: end, excerpt: excerptFor(segments, clip.startSeconds, end), teaser };
        }
        if (end !== null || !check.penalty) return clip;
        found.penalized += 1;
        return { ...penalized(clip, check.penalty), reason: `${clip.reason.trim()} · Ojo: ${ENDING_NOTES[check.problem]}.`.slice(0, 500) };
      }).sort(byPriority).map((clip, index) => ({ ...clip, rank: index + 1 }));
      if (found.moved || found.penalized) console.info("Clip endings checked", { jobId: job.id, ...found });
    }
    // The laugh, applause or shout right after the payoff is part of the moment (it is what people rewatch): when the
    // audio shows one against the end, the clip runs on until it is over (lib/clips/reaction-tail). Talk-cut modes only;
    // sports have their own celebration rule below. Off with CLIPS_REACTION_TAIL=false.
    if (selected.length && !visualPicked && !looksLikeSport && resolveModeProfile(clipRequest).cutStyle === "speech" && (audioEvents.length || audioCues.length) && process.env.CLIPS_REACTION_TAIL !== "false") {
      const preset = clipDurationPreset(clipRequest, clipContext);
      let extended = 0;
      selected = selected.map((clip) => {
        const nextStart = Math.min(...selected.filter((other) => other !== clip && other.startSeconds > clip.startSeconds).map((other) => other.startSeconds), Infinity);
        const limit = Math.min(clip.startSeconds + preset.max + 1, nextStart - 0.2, asset?.durationSeconds ?? Infinity);
        const end = reactionTail({ start: clip.startSeconds, end: clip.endSeconds }, { events: audioEvents, cues: audioCues }, limit);
        if (end === null) return clip;
        extended += 1;
        return { ...clip, endSeconds: end, excerpt: excerptFor(segments, clip.startSeconds, end) };
      });
      if (extended) console.info("Clips kept the reaction after their payoff", { jobId: job.id, clips: extended });
    }
    // Sports: a clip that ends on a goal or a crowd peak runs on through the celebration (lib/clips/celebration).
    if (looksLikeSport && selected.length && (sportsMoments?.scoreChanges.length || audioCues.length)) {
      let extended = 0;
      selected = selected.map((clip) => {
        const end = celebrationEnd(clip, { scoreChanges: sportsMoments?.scoreChanges ?? [], peaks: audioCues, replays: sportsMoments?.replays ?? [] }, { maxDuration: kingLeagueMode ? 60 : clipDurations.max + 8, videoEnd: asset?.durationSeconds ?? clip.endSeconds });
        if (end <= clip.endSeconds) return clip;
        extended += 1;
        return { ...clip, endSeconds: end };
      });
      if (extended) console.info("Clips extended through the celebration", { jobId: job.id, clips: extended });
    }
    // Action mode: retain a short aftermath when the selected moment's measured motion peak reaches the clip's end.
    // This changes only in/out points after selection; it never changes which clips or how many were selected.
    if (clipRequest.layout === "motion" && !isKickStream && selected.length && visualActionCues?.length && asset?.durationSeconds) {
      let adjusted = 0;
      const selectedBeforeFollowThrough = selected;
      selected = selected.map((clip) => {
        const maxDuration = clipDurations.max + 8;
        const nextStart = actionSetupStart(clip, visualActionCues!, {
          maxDuration,
          previousClipEnds: selectedBeforeFollowThrough.filter((other) => other !== clip && other.endSeconds <= clip.startSeconds).map((other) => other.endSeconds),
          replays: sportsMoments?.replays ?? [],
        });
        const withSetup = nextStart < clip.startSeconds ? { ...clip, startSeconds: nextStart } : clip;
        const nextEnd = actionFollowThroughEnd(withSetup, visualActionCues!, {
          videoEnd: asset.durationSeconds!,
          maxDuration,
          nextClipStarts: selectedBeforeFollowThrough.filter((other) => other !== clip).map((other) => other.startSeconds),
          replays: sportsMoments?.replays ?? [],
        });
        if (nextStart >= clip.startSeconds && nextEnd <= clip.endSeconds) return clip;
        adjusted += 1;
        const teaser = clip.teaser ? teaserWithin({ teaser_start_seconds: clip.teaser.start, teaser_end_seconds: clip.teaser.end }, { start: nextStart, end: nextEnd }) : null;
        return { ...clip, startSeconds: nextStart, endSeconds: nextEnd, excerpt: excerptFor(segments, nextStart, nextEnd), teaser };
      });
      if (adjusted) console.info("Action clips kept their immediate setup and aftermath", { jobId: job.id, clips: adjusted });
    }
    // The first frame is the first thing anyone sees: a clip that opens on black or a blank picture while the rest of it has
    // an image costs a few points (lib/video/frame-check; free, no AI). Off with CLIPS_FRAME_CHECK=false.
    if (selected.length && asset?.hasVideo && asset.objectKey && !musicMode && process.env.CLIPS_FRAME_CHECK !== "false") {
      const frameSource = getLocalObjectPath(asset.objectKey);
      let flagged = 0;
      const checked: typeof selected = [];
      for (const clip of selected) {
        throwIfCancelled();
        // A source that cannot be read costs the clip nothing.
        const kinds = await frameKinds(frameSource, { start: clip.startSeconds, end: clip.endSeconds }).catch((error: unknown) => {
          if (isCancelled()) throw error;
          return null;
        });
        const { penalty, note } = framePenalty(kinds);
        if (!penalty) { checked.push(clip); continue; }
        flagged += 1;
        checked.push({ ...penalized(clip, penalty), reason: `${clip.reason.trim()} · Ojo: ${note}.`.slice(0, 500) });
      }
      if (flagged) {
        selected = checked.sort(byPriority).map((clip, index) => ({ ...clip, rank: index + 1 }));
        console.info("Clips with an empty first frame", { jobId: job.id, flagged });
      }
    }
    // The hook of each clip (the moment shown first): the one the AI proposed stays unless another is clearly stronger, and in
    // sports and streams the real peak (the goal, the roar, the reaction) is chosen from the sound and the scoreboard
    // (lib/clips/hook). Off with CLIPS_HOOK_PICK=false: then each clip keeps the hook the AI proposed.
    if (selected.length && !musicMode && process.env.CLIPS_HOOK_PICK !== "false") {
      const mode = isKickStream ? "stream" as const : looksLikeSport ? "sport" as const : "talk" as const;
      const sourcePath = asset?.objectKey ? getLocalObjectPath(asset.objectKey) : null;
      const counts = { kept: 0, changed: 0, added: 0, none: 0 };
      const withHooks: typeof selected = [];
      for (const clip of selected) {
        throwIfCancelled();
        const range = { start: clip.startSeconds, end: clip.endSeconds };
        // A source that cannot be read only costs this clip its local sound peaks, never the whole search.
        const local = sourcePath ? await localAudioCues(sourcePath, range).catch(() => []) : [];
        const wholeVideo = audioCues.filter((cue) => cue.peakSeconds >= range.start && cue.peakSeconds <= range.end && !local.some((other) => Math.abs(other.peakSeconds - cue.peakSeconds) < 0.5));
        const best = chooseHook(range, mode, {
          words: transcriptTimes.words,
          segments,
          contextText: [clip.title, clip.hook, clip.reason].filter(Boolean).join(" "),
          audioCues: [...wholeVideo, ...local],
          audioEvents: audioEvents.filter((event) => event.peakSeconds >= range.start && event.peakSeconds <= range.end),
          heatmap,
          scoreChanges: sportsMoments?.scoreChanges,
          actionCues: visualActionCues?.filter((cue) => cue.peakSeconds >= range.start && cue.peakSeconds <= range.end),
          proposed: clip.teaser,
        });
        const teaser = best ? { start: best.start, end: best.end } : null;
        if (!teaser) counts.none += 1;
        else if (!clip.teaser) counts.added += 1;
        else if (Math.abs(teaser.start - clip.teaser.start) < 0.5) counts.kept += 1;
        else counts.changed += 1;
        withHooks.push({ ...clip, teaser });
      }
      selected = withHooks;
      console.info("Hooks of the clips chosen", { jobId: job.id, mode, ...counts });
    }
    // Humor: the meme text of each clip, written by looking at it.
    const humorMemes = clipRequest.contentMode === "humor" && selected.length
      ? await memesForClips({ sourcePath: asset?.objectKey ? getLocalObjectPath(asset.objectKey) : null, drafts: selected.map((clip) => ({ startSeconds: clip.startSeconds, endSeconds: clip.endSeconds, title: clip.title, hook: clip.hook, excerpt: clip.excerpt })), language: transcript.language, level: humorLevel, sourceTitle, ask: askAi })
      : null;
    if (kickGtaviMode && selected.length < clipRequest.maxClips && supportsImages(activeAi) && await canRescue()) {
      await db.update(videoJobs).set({ progress: 91, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const before = selected.length;
      const additions = await kickGtaviSignalSearch(clipRequest.maxClips - before, selected.map((clip) => ({ start: clip.startSeconds, end: clip.endSeconds, title: clip.title })));
      selected = appendClipBackfill(selected, additions, clipRequest.maxClips);
      console.info("GTAVI supplemental search", { jobId: job.id, requested: clipRequest.maxClips, before, proposed: additions.length, total: selected.length });
    }
    if (kickNormalMode && selected.length < clipRequest.maxClips && asset?.objectKey && asset.durationSeconds && supportsImages(activeAi) && process.env.CLIPS_SIGNAL_FALLBACK !== "false") {
      await db.update(videoJobs).set({ progress: 91, errorCode: null, errorMessage: null, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
      const before = selected.length;
      const additions = await kickNormalSignalSearch(clipRequest.maxClips - before, selected.map((clip) => ({ start: clip.startSeconds, end: clip.endSeconds, title: clip.title })));
      selected = appendClipBackfill(selected, additions, clipRequest.maxClips);
      console.info("Normal Kick supplemental search", { jobId: job.id, requested: clipRequest.maxClips, before, proposed: additions.length, total: selected.length });
    }
    if (movieHighlightsMode && selected.length && asset?.objectKey && asset.durationSeconds) {
      const aligned = await alignMovieHighlightShotCuts(getLocalObjectPath(asset.objectKey), selected, clipDurations, asset.durationSeconds);
      const adjusted = aligned.filter((clip, index) => clip.startSeconds !== selected[index]?.startSeconds || clip.endSeconds !== selected[index]?.endSeconds).length;
      if (adjusted) {
        selected = aligned.map((clip) => ({ ...clip, excerpt: excerptFor(segments, clip.startSeconds, clip.endSeconds) }));
        console.info("Movie highlight clip edges aligned to nearby shot cuts", { jobId: job.id, adjusted, checked: Math.min(20, selected.length) });
      }
    }
    const finalScoreFloor = clipSelectionScoreFloor(clipRequest);
    selected = selected
      .filter((clip) => clipRequest.selectionPolicy === "quantity" || clip.score >= finalScoreFloor)
      .slice(0, clipRequest.maxClips)
      .map((clip, index) => ({ ...clip, rank: index + 1 }));
    if (selected.length) {
      const autoRender = process.env.CLIPS_AUTO_RENDER !== "false";
      const clipLayout = isKickStream ? "kick_streamer" as const : clipRequest.layout;
      // The caption style the project's channel starts with (Canales), if it set one.
      const [channelRow] = await db.select({ defaults: channels.defaults }).from(projects).innerJoin(channels, eq(channels.id, projects.channelId)).where(eq(projects.id, job.projectId)).limit(1);
      const channelCaptions = channelRow?.defaults?.captionStyle;
      const profileCaptions = channelCaptions ?? captionStyleForEditorialProfile(clipRequest.editorialProfile);
      // The creator's own ratings: where clips with the hook were clearly rated worse than those without, new ones start without it.
      const [projectRow] = await db.select({ channelId: projects.channelId }).from(projects).where(eq(projects.id, job.projectId)).limit(1);
      const hookOff = await readHookEffect(job.ownerId, projectRow?.channelId ?? null).then(hookShouldStartOff).catch(() => false);
      const inserted = await db.insert(clips).values(selected.map((clip) => ({
        ...clip,
        ...(kingLeagueMode ? { hashtags: [...new Set([...clip.hashtags, "KLClip", "KingsCupItaly", "Italia"])] } : {}),
        projectId: job.projectId,
        assetId: job.assetId,
        ownerId: job.ownerId,
        generationJobId: job.id,
        transcriptJobId: transcript.jobId,
        provider: activeAi.provider,
        model: activeAi.model,
        renderOptions: {
          ...DEFAULT_RENDER_OPTIONS,
          ...(channelCaptions || clipRequest.editorialProfile !== "general" ? { captionStyle: profileCaptions } : {}),
          ...(channelRow?.defaults?.captionCustomization ? { captionCustomization: channelRow.defaults.captionCustomization } : {}),
          ...(channelRow?.defaults?.renderPreset ? { renderPreset: channelRow.defaults.renderPreset } : {}),
          layout: clipLayout,
          ...(kickGtaviMode ? { kickStreamerProfile: "gtavi" as const } : kickCharlaMode ? { kickStreamerProfile: "charla" as const } : {}),
          ...(clipRequest.layout === "motion" ? { motionTarget: clipRequest.motionTarget } : {}),
          ...(musicMode ? { contentMode: "music" as const } : {}),
          ...(clipRequest.contentMode === "hook" ? { contentMode: "hook" as const } : {}),
          ...(kingLeagueMode ? { contentMode: "king_league_italy" as const, autoZoom: false, smoothCamera: true, splitMode: "auto" as const } : {}),
          ...(movieHighlightsMode ? { contentMode: "movie_highlights" as const, autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never" as const } : {}),
          ...(!clipRequest.autoLayout && clipRequest.layout === "follow" && clipRequest.busyScene ? { busyScene: true } : {}),
          // For an automatic framing choice, wait until render has analysed the actual scene before applying
          // camera-specific defaults; a talking-head default must not leak into an action or full-frame clip.
          ...(!clipRequest.autoLayout ? defaultImprovements(clipLayout, {
            contentMode: clipRequest.contentMode === "general" ? undefined : clipRequest.contentMode === "kick_streamer" ? undefined : clipRequest.contentMode,
            busyScene: clipRequest.busyScene,
            kickStreamerProfile: clipRequest.kickStreamerProfile,
          }) : {}),
          ...(kingLeagueMode ? { autoZoom: false, smoothCamera: true, splitMode: "auto" as const } : {}),
          ...(humorMemes ? { ...humorDefaults(), ...humorRenderOptions(humorMemes[selected.indexOf(clip)]) } : clipRequest.contentMode === "humor" ? humorDefaults() : {}),
          ...(clipRequest.contentMode === "hook" ? { autoZoom: false, smoothCamera: true, splitMode: "never" as const } : {}),
          // Song clips keep one calm performer shot: no beat-driven punch-ins, flash-forward or split screen.
          ...(musicMode ? { autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never" as const } : {}),
          ...(hookOff ? { coldOpen: false } : {}),
          // "Automático": the worker picks each clip's mode from its picture when it renders it (see render.ts).
          ...(clipRequest.autoLayout && !isKickStream && !musicMode ? { autoLayout: true } : {}),
          // "Edición viral": the template effects are applied over each render (lib/viral-edit).
          ...viralEditRenderOptions(clipRequest.viralEdit),
        },
        ...(autoRender ? { renderState: "queued" } : {}),
      }))).onConflictDoNothing().returning({ id: clips.id });
      // Clips are rendered right away (vertical, dynamic captions) so the videos are ready without extra clicks.
      if (autoRender) {
        const queue = await getJobQueue();
        for (const clip of inserted) await queue.send(RENDER_QUEUE, { clipId: clip.id, ownerId: job.ownerId }, { singletonKey: clip.id });
      }
    }
    await db.update(videoJobs).set({
      state: "completed",
      progress: 100,
      // An empty result is a real outcome, not an error: tell the user instead of inventing clips.
      errorCode: selected.length ? null : "no_clips_found",
      errorMessage: selected.length ? null : candidateReviewCount > 0
        ? clipRequest.selectionPolicy === "quantity"
          ? `Se revisaron ${candidateReviewCount} momentos candidatos, pero ninguno pudo convertirse en un clip válido y distinto. No se generaron clips.`
          : `Se revisaron ${candidateReviewCount} momentos candidatos, pero ninguno pasó los controles finales de calidad y duplicados. No se generaron clips.`
        : existingForSearch.length
          ? "La IA no encontró momentos nuevos distintos de los clips que ya tienes."
          : clipRequest.selectionPolicy === "quantity"
            ? "La búsqueda no devolvió momentos candidatos utilizables en este material."
            : "La búsqueda no devolvió momentos candidatos que cumplieran los criterios de calidad en este material.",
      updatedAt: new Date(),
    }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    console.info("Clip detection completed", { jobId: job.id, proposed: candidatesProposed, reviewed: candidateReviewCount, accepted: selected.length });
  } catch (error) {
    // Paused, cancelled or deleted by the user while running: their action already set the state.
    if (isCancelled()) return;
    const problem = failure(error);
    const canRetry = problem.retryable && attempt < maxRetries;
    await db.update(videoJobs).set({ state: canRetry ? "retrying" : "failed", errorCode: problem.code, errorMessage: problem.message, updatedAt: new Date() }).where(and(eq(videoJobs.id, job.id), jobNotStopped));
    if (canRetry) throw new Error(problem.code);
    console.error("Clip detection failed", { jobId: job.id, code: problem.code, detail: problem.detail });
  }
}
