CREATE TABLE "owner_recovery" (
	"user_id" text PRIMARY KEY NOT NULL,
	"questions" jsonb NOT NULL,
	"answer_hashes" jsonb NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "hook_panel_kind" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "hook_video_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "hook_video_parent_asset_id" uuid;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "hook_video_start_seconds" double precision;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "king_league_logo_object_key" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "king_league_logo_aspect_ratio" double precision;--> statement-breakpoint
ALTER TABLE "owner_recovery" ADD CONSTRAINT "owner_recovery_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT IF EXISTS "media_assets_hook_video_asset_id_media_assets_id_fk";--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_hook_video_asset_id_media_assets_id_fk" FOREIGN KEY ("hook_video_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT IF EXISTS "media_assets_hook_video_parent_asset_id_media_assets_id_fk";--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_hook_video_parent_asset_id_media_assets_id_fk" FOREIGN KEY ("hook_video_parent_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;