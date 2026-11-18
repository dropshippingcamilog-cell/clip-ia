ALTER TABLE "clips" ADD COLUMN IF NOT EXISTS "title_options" jsonb;--> statement-breakpoint
ALTER TABLE "clips" ADD COLUMN IF NOT EXISTS "performance" jsonb;
