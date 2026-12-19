CREATE TABLE "tusk"."content_grant" (
	"scope" text NOT NULL,
	"scope_id" text NOT NULL,
	"account_id" text NOT NULL,
	"from_account_id" text NOT NULL,
	"epoch" bigint NOT NULL,
	"record" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "content_grant_scope_scope_id_account_id_pk" PRIMARY KEY("scope","scope_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "tusk"."content_link" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"scope_id" text NOT NULL,
	"account_id" text NOT NULL,
	"created_by" text NOT NULL,
	"epoch" bigint NOT NULL,
	"record" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "content_grant_account_idx" ON "tusk"."content_grant" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "content_grant_from_idx" ON "tusk"."content_grant" USING btree ("from_account_id");--> statement-breakpoint
CREATE INDEX "content_link_account_idx" ON "tusk"."content_link" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "content_link_created_by_idx" ON "tusk"."content_link" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "content_link_scope_idx" ON "tusk"."content_link" USING btree ("scope_id");