CREATE TABLE "watchlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"market" text DEFAULT 'tse' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watchlist_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE INDEX "watchlist_created_idx" ON "watchlist" USING btree ("created_at");