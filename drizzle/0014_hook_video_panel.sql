ALTER TABLE "media_assets" ADD COLUMN "hook_panel_kind" text;
ALTER TABLE "media_assets" ADD COLUMN "hook_video_asset_id" uuid;
ALTER TABLE "media_assets" ADD COLUMN "hook_video_parent_asset_id" uuid;
ALTER TABLE "media_assets" ADD COLUMN "hook_video_start_seconds" double precision;

ALTER TABLE "media_assets"
  ADD CONSTRAINT "media_assets_hook_video_asset_id_media_assets_id_fk"
  FOREIGN KEY ("hook_video_asset_id") REFERENCES "media_assets"("id") ON DELETE SET NULL;
ALTER TABLE "media_assets"
  ADD CONSTRAINT "media_assets_hook_video_parent_asset_id_media_assets_id_fk"
  FOREIGN KEY ("hook_video_parent_asset_id") REFERENCES "media_assets"("id") ON DELETE CASCADE;

CREATE INDEX "media_assets_hook_video_parent_idx" ON "media_assets" USING btree ("hook_video_parent_asset_id");
