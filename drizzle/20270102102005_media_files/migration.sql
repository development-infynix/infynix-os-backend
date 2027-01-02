CREATE TABLE "media_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"tenant_id" uuid NOT NULL,
	"folder" text NOT NULL,
	"kind" text DEFAULT 'image' NOT NULL,
	"name" text NOT NULL,
	"file_key" text NOT NULL,
	"thumb_key" text,
	"size" integer,
	"content_type" text NOT NULL,
	"width" integer,
	"height" integer,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "media_files_folder" CHECK (folder IN ('proposals', 'quotes', 'organisation')),
	CONSTRAINT "media_files_kind" CHECK (kind IN ('image', 'logo', 'seal', 'signature'))
);
--> statement-breakpoint
ALTER TABLE "media_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "media_files_tenant_key_key" ON "media_files" ("tenant_id","file_key");--> statement-breakpoint
CREATE INDEX "media_files_tenant_created_idx" ON "media_files" ("tenant_id","created_at","id");--> statement-breakpoint
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_tenant_id_tenants_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_uploaded_by_users_id_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "media_files" AS PERMISSIVE FOR ALL TO "infynix_tenant" USING ("media_files"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid) WITH CHECK ("media_files"."tenant_id" = (nullif(current_setting('app.tenant_id', true), ''))::uuid);--> statement-breakpoint
-- [hand-written] Files are archived, never deleted: documents keep using them.
GRANT SELECT, INSERT, UPDATE ON "media_files" TO "infynix_tenant";--> statement-breakpoint
-- [hand-written] The Organisation folder follows the logo, in the same statement.
CREATE FUNCTION organisation_logo_media() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.logo_key IS NOT DISTINCT FROM OLD.logo_key THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND OLD.logo_key IS NOT NULL THEN
    UPDATE media_files SET archived_at = now()
     WHERE tenant_id = OLD.tenant_id AND file_key = OLD.logo_key AND archived_at IS NULL;
  END IF;
  IF NEW.logo_key IS NOT NULL THEN
    INSERT INTO media_files (tenant_id, folder, kind, name, file_key, size, content_type, uploaded_by)
    VALUES (NEW.tenant_id, 'organisation', 'logo', NEW.logo_name, NEW.logo_key, NEW.logo_size, NEW.logo_content_type, NEW.updated_by)
    ON CONFLICT (tenant_id, file_key) DO UPDATE SET archived_at = NULL;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER organisation_logo_media AFTER INSERT OR UPDATE OF logo_key ON "organisation_settings"
  FOR EACH ROW EXECUTE FUNCTION organisation_logo_media();--> statement-breakpoint
-- [hand-written] And the seals and signatures: added, renamed, archived.
CREATE FUNCTION organisation_image_media() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO media_files (tenant_id, folder, kind, name, file_key, size, content_type, uploaded_by, created_at, archived_at)
  VALUES (NEW.tenant_id, 'organisation', NEW.kind, NEW.title, NEW.file_key, NEW.file_size, NEW.content_type,
          NEW.created_by, NEW.created_at, NEW.archived_at)
  ON CONFLICT (tenant_id, file_key) DO UPDATE SET name = excluded.name, archived_at = excluded.archived_at;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE TRIGGER organisation_image_media AFTER INSERT OR UPDATE ON "organisation_images"
  FOR EACH ROW EXECUTE FUNCTION organisation_image_media();--> statement-breakpoint
-- [hand-written] What's already uploaded. First, Organisation.
INSERT INTO "media_files" ("tenant_id", "folder", "kind", "name", "file_key", "size", "content_type", "uploaded_by", "created_at")
SELECT "tenant_id", 'organisation', 'logo', "logo_name", "logo_key", "logo_size", "logo_content_type", "updated_by", "updated_at"
FROM "organisation_settings" WHERE "logo_key" IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "media_files" ("tenant_id", "folder", "kind", "name", "file_key", "size", "content_type", "uploaded_by", "created_at", "archived_at")
SELECT "tenant_id", 'organisation', "kind", "title", "file_key", "file_size", "content_type", "created_by", "created_at", "archived_at"
FROM "organisation_images"
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Then the images in drafts and sent versions. They were never listed, so
-- they're named after their document and their size isn't known.
INSERT INTO "media_files" ("tenant_id", "folder", "kind", "name", "file_key", "content_type", "uploaded_by", "created_at")
SELECT DISTINCT ON (d."tenant_id", k."key")
       d."tenant_id", 'proposals', 'image', 'From ' || d."code", k."key",
       CASE WHEN k."key" ILIKE '%.png' THEN 'image/png' WHEN k."key" ILIKE '%.webp' THEN 'image/webp' ELSE 'image/jpeg' END,
       d."created_by", d."created_at"
FROM (
  SELECT "tenant_id", "code", "created_by", "created_at", "pages", "design" FROM "proposals"
  UNION ALL
  SELECT v."tenant_id", p."code", p."created_by", p."created_at", v."snapshot" -> 'pages', v."snapshot" -> 'design'
  FROM "proposal_versions" v JOIN "proposals" p ON p."tenant_id" = v."tenant_id" AND p."id" = v."proposal_id"
) d
CROSS JOIN LATERAL (
  SELECT d."design" ->> 'coverKey' AS "key"
  UNION ALL
  SELECT jsonb_path_query(d."pages", '$[*].blocks[*] ? (@.type == "image").data.key') #>> '{}'
) k
WHERE k."key" LIKE 'tenants/' || d."tenant_id" || '/proposals/%'
ORDER BY d."tenant_id", k."key", d."created_at"
ON CONFLICT DO NOTHING;
