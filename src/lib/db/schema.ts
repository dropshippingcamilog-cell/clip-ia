import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  bigint,
  index,
  integer,
  doublePrecision,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { ManualEditSettings } from "@/lib/clips/manual-edit";
import type { CaptionCustomization, CaptionStyle } from "@/lib/clips/caption-style";
import type { RenderPreset } from "@/lib/video/render-presets";
import type { RenderedCameraPath } from "@/lib/clips/camera-path";
import type { ChannelDefaults } from "@/lib/channels";
import type { SocialCopy } from "@/lib/social/platforms";
import type { MemeOption, MemeStyle, MemeText } from "@/lib/clips/humor";
import type { ViralEditOptions } from "@/lib/viral-edit/plan";

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export type TimedSegment = { start: number; end: number; text: string; speaker?: string };
export type TimedWord = { start: number; end: number; text: string; speaker?: string };

// Better Auth core tables. Keep their field names aligned with auth.ts and its adapter.
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  emailVerified: boolean("emailVerified").notNull().default(false),
  image: text("image"),
  role: text("role").notNull().default("member"),
  createdAt: instant("createdAt").notNull().defaultNow(),
  updatedAt: instant("updatedAt").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("user_email_unique").on(table.email),
  uniqueIndex("user_single_owner_unique").on(table.role).where(sql`${table.role} = 'owner'`),
  index("user_role_idx").on(table.role),
]);

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: instant("expiresAt").notNull(),
  token: text("token").notNull(),
  createdAt: instant("createdAt").notNull().defaultNow(),
  updatedAt: instant("updatedAt").notNull().defaultNow(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  userId: text("userId").notNull().references(() => user.id, { onDelete: "cascade" }),
}, (table) => [uniqueIndex("session_token_unique").on(table.token), index("session_user_idx").on(table.userId)]);

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("accountId").notNull(),
  providerId: text("providerId").notNull(),
  userId: text("userId").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("accessToken"),
  refreshToken: text("refreshToken"),
  idToken: text("idToken"),
  accessTokenExpiresAt: instant("accessTokenExpiresAt"),
  refreshTokenExpiresAt: instant("refreshTokenExpiresAt"),
  scope: text("scope"),
  password: text("password"),
  createdAt: instant("createdAt").notNull().defaultNow(),
  updatedAt: instant("updatedAt").notNull().defaultNow(),
}, (table) => [index("account_user_idx").on(table.userId)]);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: instant("expiresAt").notNull(),
  createdAt: instant("createdAt").notNull().defaultNow(),
  updatedAt: instant("updatedAt").notNull().defaultNow(),
}, (table) => [index("verification_identifier_idx").on(table.identifier)]);

// A channel the creator publishes to (see lib/channels): its projects, logo and starting settings.
export const channels = pgTable("channels", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  color: text("color").notNull().default("#7c5cff"),
  logoObjectKey: text("logo_object_key"),
  sourceUrl: text("source_url"),
  defaults: jsonb("defaults").$type<ChannelDefaults>().notNull().default({}),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (table) => [index("channels_owner_created_idx").on(table.ownerId, table.createdAt)]);

export const projects = pgTable("projects", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  // Deleting a channel keeps its projects; they go back to "Sin canal".
  channelId: uuid("channel_id").references(() => channels.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (table) => [index("projects_owner_created_idx").on(table.ownerId, table.createdAt), index("projects_channel_idx").on(table.channelId)]);

export const mediaAssets = pgTable("media_assets", {
  id: uuid("id").defaultRandom().primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  originalName: text("original_name").notNull(),
  objectKey: text("object_key").notNull(),
  mediaType: text("media_type").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
  /** Private still image shown in the lower panel of Hook-mode renders. */
  hookImageObjectKey: text("hook_image_object_key"),
  hookImageAspectRatio: doublePrecision("hook_image_aspect_ratio"),
  /** Selected still/video source for Hook's lower panel. Null keeps legacy image rows compatible. */
  hookPanelKind: text("hook_panel_kind"),
  /** Private video asset selected for Hook's lower panel. */
  hookVideoAssetId: uuid("hook_video_asset_id").references((): AnyPgColumn => mediaAssets.id, { onDelete: "set null" }),
  /** Marks hidden child uploads that provide a Hook panel video. */
  hookVideoParentAssetId: uuid("hook_video_parent_asset_id").references((): AnyPgColumn => mediaAssets.id, { onDelete: "cascade" }),
  /** Default lower video in-point, in seconds. A clip can override it in renderOptions. */
  hookVideoStartSeconds: doublePrecision("hook_video_start_seconds"),
  /** Private campaign logo used only by King League Italy framing. */
  kingLeagueLogoObjectKey: text("king_league_logo_object_key"),
  kingLeagueLogoAspectRatio: doublePrecision("king_league_logo_aspect_ratio"),
  sha256: text("sha256"),
  durationSeconds: doublePrecision("duration_seconds"),
  hasVideo: boolean("has_video"),
  // Set for videos imported from a platform link (YouTube, Facebook…).
  sourceUrl: text("source_url"),
  uploadSessionKey: text("upload_session_key"),
  state: text("state").notNull().default("pending_upload"),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("media_assets_object_key_unique").on(table.objectKey),
  uniqueIndex("media_assets_upload_session_unique").on(table.uploadSessionKey),
  index("media_assets_owner_idx").on(table.ownerId, table.createdAt),
]);

export const videoJobs = pgTable("video_jobs", {
  id: uuid("id").defaultRandom().primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  assetId: uuid("asset_id").notNull().references(() => mediaAssets.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  // For derived jobs (clip generation) the transcription job whose output they consume.
  sourceJobId: uuid("source_job_id"),
  options: jsonb("options").$type<Record<string, unknown>>(),
  state: text("state").notNull().default("queued"),
  progress: integer("progress").notNull().default(0),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  idempotencyKey: text("idempotency_key").notNull(),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("video_jobs_owner_idempotency_unique").on(table.ownerId, table.idempotencyKey),
  index("video_jobs_owner_created_idx").on(table.ownerId, table.createdAt),
  index("video_jobs_state_idx").on(table.state),
]);

export const transcripts = pgTable("transcripts", {
  id: uuid("id").defaultRandom().primaryKey(),
  jobId: uuid("job_id").notNull().references(() => videoJobs.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  language: text("language"),
  text: text("text").notNull(),
  timedSegments: jsonb("timed_segments").$type<TimedSegment[]>(),
  timedWords: jsonb("timed_words").$type<TimedWord[]>(),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (table) => [uniqueIndex("transcripts_job_unique").on(table.jobId), index("transcripts_owner_idx").on(table.ownerId)]);

export const transcriptionChunks = pgTable("transcription_chunks", {
  id: uuid("id").defaultRandom().primaryKey(),
  jobId: uuid("job_id").notNull().references(() => videoJobs.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  chunkIndex: integer("chunk_index").notNull(),
  startSeconds: doublePrecision("start_seconds").notNull(),
  durationSeconds: doublePrecision("duration_seconds").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  providerRequestId: text("provider_request_id"),
  language: text("language"),
  text: text("text").notNull(),
  timedSegments: jsonb("timed_segments").$type<TimedSegment[]>(),
  timedWords: jsonb("timed_words").$type<TimedWord[]>(),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("transcription_chunks_job_index_unique").on(table.jobId, table.chunkIndex),
  index("transcription_chunks_owner_idx").on(table.ownerId, table.jobId),
]);

export type ClipRenderOptions = {
  layout: "crop" | "blur" | "follow" | "exterior" | "motion" | "kick_streamer";
  /** Editorial profile inside Streamer de Kick; only GTAVI enables game-character-aware framing. */
  kickStreamerProfile?: "normal" | "gtavi" | "charla";
  /** The selected song editorial mode; its framing uses the follow camera with music-specific defaults. */
  contentMode?: "music" | "hook" | "humor" | "king_league_italy" | "movie_story" | "movie_highlights";
  /** Hook only: lower-panel video in-point, in seconds from its own source. */
  hookBottomStartSeconds?: number;
  storyNarrationText?: string;
  storyNarrationVoice?: "es_MX-claude-high" | "es_MX-ald-medium";
  storyNarrationAudioKey?: string;
  storyNarrationDuration?: number;
  /** Sentence-level caption timings within the locally generated Movie Story narration. */
  storyNarrationSegments?: Array<{ start: number; end: number; text: string }>;
  /** Humor: the meme text drawn over the top of the clip (see lib/clips/humor). */
  /** "Edición viral": template-style effects applied over the rendered clip (lib/viral-edit). */
  viralEdit?: ViralEditOptions;
  memeText?: MemeText;
  /** Humor: look of the meme text; a white bar with black letters when omitted. */
  memeStyle?: MemeStyle;
  /** Humor: the other texts the AI proposed for this clip, to pick from in the editor. */
  memeOptions?: MemeOption[];
  captions: boolean;
  captionStyle: CaptionStyle;
  captionCustomization?: CaptionCustomization;
  renderPreset?: RenderPreset;
  // Optional improvements: each one is off unless set to true (see _clip-editor/extras).
  /** Automatic punch-ins on new sentences (follow, Kick and fixed crop). */
  autoZoom?: boolean;
  /** Shorten long pauses and cut filler sounds (never in motion or Kick). */
  tightenPauses?: boolean;
  /** Show the clip's strongest line first as a flash-forward hook, when the AI found one. */
  coldOpen?: boolean;
  /** The hook without its marks (no flash and no label); the sound fades stay so the cuts make no click. */
  plainHook?: boolean;
  /** 60 fps output for motion and Kick when the source has 50–60 fps. */
  fps60?: boolean;
  /** Spring camera that holds still longer and moves more softly (follow and Kick). */
  smoothCamera?: boolean;
  /** «Escena movida»: "follow" with the steadier framing for videos that cut and move a lot (lib/video/framing/busy-scene). */
  busyScene?: boolean;
  /** «Rostro seguro»: the framing review corrects the camera sooner when the face drifts near the edge, and automatic punch-ins never push in while it is there. */
  edgeSafety?: boolean;
  /** «Cambios suaves»: abrupt speaker-tracking jumps that do not coincide with a cut are stretched into a smooth pan. */
  smoothJumps?: boolean;
  /** «Subtítulos sin choques»: when faces, play or scoreboard cover both usual caption lanes, captions move to a free lane at the very top. */
  captionAvoidance?: boolean;
  /** GTAVI only: the webcam box follows the face and keeps a steady face size. Opt-in. */
  gtaviFaceFollow?: boolean;
  /** GTAVI only: short zoom to the face during shouts and laughs. Opt-in. */
  gtaviReactionZoom?: boolean;
  /** GTAVI only: the game panel keeps to the main character. Opt-in. */
  gtaviMainCharacter?: boolean;
  /** GTAVI only: the game panel follows the vehicle in chases. Opt-in. */
  gtaviVehicleFollow?: boolean;
  /** GTAVI only: the game panel leans toward strong on-screen events, then returns. Opt-in. */
  gtaviActionFollow?: boolean;
  /** GTAVI only: smaller webcam box, more gameplay. Opt-in. */
  gtaviMoreGameplay?: boolean;
  /** GTAVI only: steadier game crop in chases and crashes. Opt-in. */
  gtaviSteadyChase?: boolean;
  /** Also look for small faces in two halves of wide shots (slower analysis). */
  wideShotFaces?: boolean;
  /** Kick: webcam overlay on top and game below, when the stream has one. */
  streamerLayout?: boolean;
  /** Numbers and title words highlighted in the captions. */
  captionKeywords?: boolean;
  /** Mild clip-wide contrast and saturation adjustment; opt-in, and omitted for Music and Hook. */
  softColorCorrection?: boolean;
  /** Mild constant-noise reduction for speech-led framings; Music keeps its original mix. */
  audioNoiseReduction?: boolean;
  /** Optional corrected transcript segments, timed relative to the clip, for subtitle text only. */
  captionOverrides?: Array<{ start: number; end: number; text: string }>;
  /** Split screen in talking clips: auto (only when two people cannot fit one shot), never, or always when possible. */
  splitMode?: "auto" | "never" | "always";
  /** Follow the person the picture suggests during long stretches where two people fit together (off by default). */
  focusMonologues?: boolean;
  /** "Automático": the worker picks this clip's framing mode from its picture when it renders it. */
  autoLayout?: boolean;
  /** Why "Automático" chose the mode it did (shown in the editor). */
  autoLayoutReason?: string;
  /** "Automático": the other framings that could suit the clip, best first («Probar otro encuadre»). */
  autoAlternatives?: Array<{ layout: "follow" | "motion" | "kick_streamer" | "blur"; reason: string }>;
  /** «Probar otro encuadre»: the framing to use on the next render instead of "Automático"'s own choice. */
  autoTry?: "follow" | "motion" | "kick_streamer" | "blur";
  /** Framings "Automático" already used for this clip (the next «Probar otro encuadre» skips them). */
  autoTried?: Array<"follow" | "motion" | "kick_streamer" | "blur">;
  /** Parts of the clip with their own camera: people talking or action (one clip that changes between both). */
  autoParts?: Array<{ start: number; end: number; state: "people" | "action" }>;
  /** Whole picture of a still screen with text: only this area of the source (fractions) is shown, bigger. */
  textFocus?: { x1: number; y1: number; x2: number; y2: number };
  /** What the last render cut (seconds of pauses, number of pauses and fillers). */
  tightened?: { removedSeconds: number; pauses: number; fillers: number };
  /** Motion mode target: infer from clip, track a soccer ball, or follow general movement. */
  motionTarget?: "auto" | "ball" | "action";
  /** Objective identified by analysis for the latest successful motion-mode render. */
  motionObjective?: string;
  /** Optional user-selected face from the lightweight tracking preview, in clip-relative seconds/source fractions. */
  followTarget?: { t: number; cx: number; cy: number };
  /** Optional primary and secondary speaker faces selected by the user. */
  followTargets?: Array<{ t: number; cx: number; cy: number }>;
  /** Optional user-selected object box, in clip-relative seconds and source-frame fractions. */
  motionFollowTarget?: { t: number; cx: number; cy: number; width: number; height: number };
  /** Up to two user-selected objects tracked together by motion mode. */
  motionFollowTargets?: Array<{ t: number; cx: number; cy: number; width: number; height: number }>;
  /** User-authored crop keyframes, aspect ratio and split-screen moments from the manual editor. */
  manualEdit?: ManualEditSettings;
  /** Set only when FFmpeg could not apply a tracked crop and rendering had to keep the full frame. */
    fallback?: "full_frame_blur" | "center_crop";
  /** Non-blocking post-render checks that tell the owner what to review manually. */
  qualityWarnings?: string[];
  /** Post-render technical score, independent from clips.score (content potential). */
  technicalQuality?: ClipTechnicalQuality;
  /** Camera the last automatic render used, after its own corrections; the manual editor starts from it. */
  renderedPath?: RenderedCameraPath;
};

export type TechnicalQualityCheck = "passed" | "review" | "not_available" | "not_applicable" | "not_requested" | "source_preserved";
export type ClipTechnicalQuality = {
  score: number;
  /** Number of applicable checks completed; a completed check can still have a review warning. */
  coverage: { completed: number; total: number };
  deductions: Array<{
    area: "picture" | "captions" | "framing" | "continuity" | "composition";
    points: number;
    reason: string;
  }>;
  checks: {
    integrity: "passed";
    dimensions: "passed";
    duration: "passed";
    audio: TechnicalQualityCheck;
    captions: TechnicalQualityCheck;
    picture: TechnicalQualityCheck;
    framing: TechnicalQualityCheck;
    continuity: TechnicalQualityCheck;
  };
};

/** `auto`: rated by the app from the views of its posts (a rating set by hand is never overwritten). */
export type ClipPerformance = { rating: "great" | "ok" | "poor"; views?: number; notedAt: string; auto?: boolean };
export type ClipReviewStatus = "pending" | "approved" | "discarded";

export const clips = pgTable("clips", {
  id: uuid("id").defaultRandom().primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  assetId: uuid("asset_id").notNull().references(() => mediaAssets.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  generationJobId: uuid("generation_job_id").notNull().references(() => videoJobs.id, { onDelete: "cascade" }),
  transcriptJobId: uuid("transcript_job_id").notNull().references(() => videoJobs.id, { onDelete: "cascade" }),
  rank: integer("rank").notNull(),
  startSeconds: doublePrecision("start_seconds").notNull(),
  endSeconds: doublePrecision("end_seconds").notNull(),
  title: text("title").notNull(),
  hook: text("hook").notNull(),
  reason: text("reason").notNull(),
  score: integer("score").notNull(),
  reviewStatus: text("review_status").$type<ClipReviewStatus>().notNull().default("pending"),
  hashtags: jsonb("hashtags").$type<string[]>().notNull(),
  excerpt: text("excerpt").notNull(),
  /** Absolute seconds of a line shown first as a flash-forward hook (see lib/clips/select teaserWithin). */
  teaser: jsonb("teaser").$type<{ start: number; end: number }>(),
  /** Other title options proposed by the AI. */
  titleOptions: jsonb("title_options").$type<string[]>(),
  /** How the clip did once published, as noted by the creator; past results guide new clip searches. */
  performance: jsonb("performance").$type<ClipPerformance>(),
  /** Post texts for each network (title, caption, hashtags), written by the AI or edited by the creator. */
  socialCopy: jsonb("social_copy").$type<SocialCopy>(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  renderState: text("render_state").notNull().default("none"),
  renderProgress: integer("render_progress").notNull().default(0),
  renderOptions: jsonb("render_options").$type<ClipRenderOptions>(),
  renderObjectKey: text("render_object_key"),
  renderSizeBytes: bigint("render_size_bytes", { mode: "number" }),
  renderErrorCode: text("render_error_code"),
  renderErrorMessage: text("render_error_message"),
  // Clickbait-style cover image (JPEG 1080x1920): none → queued → running → completed | failed.
  // Each new cover ("Otra miniatura") bumps the variant, which picks another moment and highlight colour.
  thumbnailState: text("thumbnail_state").notNull().default("none"),
  thumbnailObjectKey: text("thumbnail_object_key"),
  thumbnailText: text("thumbnail_text"),
  thumbnailHighlight: text("thumbnail_highlight"),
  thumbnailVariant: integer("thumbnail_variant").notNull().default(0),
  thumbnailErrorMessage: text("thumbnail_error_message"),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("clips_generation_rank_unique").on(table.generationJobId, table.rank),
  index("clips_owner_asset_idx").on(table.ownerId, table.assetId, table.createdAt),
  index("clips_render_state_idx").on(table.renderState),
]);

/** Immutable copies of earlier successful renders, kept so a creator can compare or restore a version. */
export const clipRenderVersions = pgTable("clip_render_versions", {
  id: uuid("id").defaultRandom().primaryKey(),
  clipId: uuid("clip_id").notNull().references(() => clips.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  objectKey: text("object_key").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  renderOptions: jsonb("render_options").$type<ClipRenderOptions>(),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (table) => [
  uniqueIndex("clip_render_versions_clip_version_unique").on(table.clipId, table.version),
  index("clip_render_versions_owner_clip_idx").on(table.ownerId, table.clipId, table.createdAt),
]);

export type StoredModels = { clips: Array<{ id: string; label: string }>; transcription: Array<{ id: string; label: string }> };

// One row per AI provider configured from the admin panel. The API key is encrypted (see lib/ai/crypto).
export const aiProviders = pgTable("ai_providers", {
  provider: text("provider").primaryKey(),
  encryptedKey: text("encrypted_key").notNull(),
  keyHint: text("key_hint").notNull(),
  models: jsonb("models").$type<StoredModels>(),
  modelsFetchedAt: instant("models_fetched_at"),
  modelsError: text("models_error"),
  updatedAt: instant("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
});

// A social media account connected to a channel profile (YouTube, Instagram, TikTok). Tokens are encrypted
// (lib/ai/crypto); they let the worker publish the channel's clips there.
export const socialAccounts = pgTable("social_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").references(() => channels.id, { onDelete: "set null" }),
  platform: text("platform").notNull(),
  externalId: text("external_id").notNull(),
  name: text("name").notNull(),
  avatarUrl: text("avatar_url"),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  expiresAt: instant("expires_at"),
  scopes: text("scopes"),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (table) => [uniqueIndex("social_accounts_owner_platform_external_unique").on(table.ownerId, table.platform, table.externalId), index("social_accounts_channel_idx").on(table.channelId)]);

export type SocialPostStats = { views?: number; likes?: number; comments?: number; checkedAt: string };

// One clip sent (or scheduled) to one account: its text, when it goes out, how it went and how it is doing.
export const socialPosts = pgTable("social_posts", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  clipId: uuid("clip_id").notNull().references(() => clips.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").references(() => channels.id, { onDelete: "set null" }),
  accountId: uuid("account_id").references(() => socialAccounts.id, { onDelete: "set null" }),
  platform: text("platform").notNull(),
  mode: text("mode").notNull().default("public"),
  title: text("title"),
  caption: text("caption").notNull(),
  scheduledAt: instant("scheduled_at").notNull(),
  state: text("state").notNull().default("scheduled"),
  externalId: text("external_id"),
  url: text("url"),
  errorMessage: text("error_message"),
  stats: jsonb("stats").$type<SocialPostStats>(),
  publishedAt: instant("published_at"),
  createdAt: instant("created_at").notNull().defaultNow(),
  updatedAt: instant("updated_at").notNull().defaultNow(),
}, (table) => [index("social_posts_owner_scheduled_idx").on(table.ownerId, table.scheduledAt), index("social_posts_clip_idx").on(table.clipId), index("social_posts_state_idx").on(table.state)]);

export const systemSettings = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: instant("updated_at").notNull().defaultNow(),
  updatedBy: text("updated_by").references(() => user.id, { onDelete: "set null" }),
});

export const adminAuditLog = pgTable("admin_audit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorId: text("actor_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  action: text("action").notNull(),
  resourceType: text("resource_type").notNull(),
  resourceId: text("resource_id"),
  outcome: text("outcome").notNull(),
  details: jsonb("details").$type<Record<string, unknown>>(),
  createdAt: instant("created_at").notNull().defaultNow(),
}, (table) => [index("admin_audit_created_idx").on(table.createdAt), index("admin_audit_actor_idx").on(table.actorId, table.createdAt)]);

export const schema = {
  user,
  session,
  account,
  verification,
  projects,
  mediaAssets,
  videoJobs,
  transcripts,
  transcriptionChunks,
  clips,
  clipRenderVersions,
  aiProviders,
  systemSettings,
  adminAuditLog,
};
