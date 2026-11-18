CREATE TABLE "clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"owner_id" text NOT NULL,
	"generation_job_id" uuid NOT NULL,
	"transcript_job_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"start_seconds" double precision NOT NULL,
	"end_seconds" double precision NOT NULL,
	"title" text NOT NULL,
	"hook" text NOT NULL,
	"reason" text NOT NULL,
	"score" integer NOT NULL,
	"hashtags" jsonb NOT NULL,
	"excerpt" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"render_state" text DEFAULT 'none' NOT NULL,
	"render_progress" integer DEFAULT 0 NOT NULL,
	"render_options" jsonb,
	"render_object_key" text,
	"render_size_bytes" bigint,
	"render_error_code" text,
	"render_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "duration_seconds" double precision;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "has_video" boolean;--> statement-breakpoint
ALTER TABLE "transcription_chunks" ADD COLUMN "timed_words" jsonb;--> statement-breakpoint
ALTER TABLE "transcripts" ADD COLUMN "timed_words" jsonb;--> statement-breakpoint
ALTER TABLE "video_jobs" ADD COLUMN "source_job_id" uuid;--> statement-breakpoint
ALTER TABLE "video_jobs" ADD COLUMN "options" jsonb;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_asset_id_media_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_generation_job_id_video_jobs_id_fk" FOREIGN KEY ("generation_job_id") REFERENCES "public"."video_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clips" ADD CONSTRAINT "clips_transcript_job_id_video_jobs_id_fk" FOREIGN KEY ("transcript_job_id") REFERENCES "public"."video_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "clips_generation_rank_unique" ON "clips" USING btree ("generation_job_id","rank");--> statement-breakpoint
CREATE INDEX "clips_owner_asset_idx" ON "clips" USING btree ("owner_id","asset_id","created_at");--> statement-breakpoint
CREATE INDEX "clips_render_state_idx" ON "clips" USING btree ("render_state");