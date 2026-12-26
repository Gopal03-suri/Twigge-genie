CREATE TYPE "public"."group_order_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TABLE "group_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"host_user_id" uuid NOT NULL,
	"cart_id" uuid,
	"token_hash" text NOT NULL,
	"status" "group_order_status" DEFAULT 'open' NOT NULL,
	"request_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_orders_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "group_orders_request_count_non_negative" CHECK ("group_orders"."request_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "added_by" text DEFAULT 'Host' NOT NULL;--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "added_by_guest_id" text;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_host_user_id_users_id_fk" FOREIGN KEY ("host_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_cart_id_carts_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."carts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_orders_host_user_id_idx" ON "group_orders" USING btree ("host_user_id");