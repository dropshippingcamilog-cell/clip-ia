-- Removes what a single-user local install never uses: credits, two-factor sign-in and the tables of a removed
-- social publishing feature (created by a migration whose file no longer exists, so IF EXISTS).
DROP TABLE "credit_ledger" CASCADE;--> statement-breakpoint
DROP TABLE "twoFactor" CASCADE;--> statement-breakpoint
ALTER TABLE "user" DROP COLUMN "twoFactorEnabled";--> statement-breakpoint
DROP TABLE IF EXISTS "social_post_targets" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "social_posts" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "social_accounts" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "social_oauth_states" CASCADE;
