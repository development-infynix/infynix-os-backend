ALTER TABLE "organisation_settings" DROP CONSTRAINT "organisation_settings_slug_lower";--> statement-breakpoint
DROP INDEX "organisation_settings_slug_key";--> statement-breakpoint
ALTER TABLE "organisation_settings" DROP COLUMN "slug";