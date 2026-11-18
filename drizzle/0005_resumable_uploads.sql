ALTER TABLE "media_assets" ADD COLUMN "upload_session_key" text;
CREATE UNIQUE INDEX "media_assets_upload_session_unique" ON "media_assets" USING btree ("upload_session_key");
