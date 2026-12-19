CREATE TABLE "tusk"."content_key" (
	"scope" text NOT NULL,
	"scope_id" text NOT NULL,
	"account_id" text NOT NULL,
	"epoch" bigint NOT NULL,
	"record" text NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "content_key_scope_scope_id_account_id_pk" PRIMARY KEY("scope","scope_id","account_id")
);
--> statement-breakpoint
ALTER TABLE "tusk"."board" ADD COLUMN "key_epoch" bigint;--> statement-breakpoint
ALTER TABLE "tusk"."workspace" ADD COLUMN "key_epoch" bigint;--> statement-breakpoint
CREATE INDEX "content_key_account_idx" ON "tusk"."content_key" USING btree ("account_id");