ALTER TABLE "clips" ADD COLUMN "thumbnail_state" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "thumbnail_object_key" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "thumbnail_text" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "thumbnail_highlight" text;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "thumbnail_variant" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN "thumbnail_error_message" text;