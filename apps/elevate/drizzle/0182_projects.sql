CREATE TABLE "ops"."board_columns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"board_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rank" text NOT NULL,
	"is_done" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "board_columns_board_id_unq" UNIQUE("board_id","id"),
	CONSTRAINT "board_columns_name_chk" CHECK (length("ops"."board_columns"."name") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "ops"."board_columns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."board_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"board_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tone" text DEFAULT 'neutral' NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "board_labels_name_chk" CHECK (length("ops"."board_labels"."name") between 1 and 30),
	CONSTRAINT "board_labels_tone_chk" CHECK ("ops"."board_labels"."tone" in ('neutral','success','warning','info','destructive'))
);
--> statement-breakpoint
ALTER TABLE "ops"."board_labels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."board_members" (
	"board_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "board_members_board_id_user_id_pk" PRIMARY KEY("board_id","user_id"),
	CONSTRAINT "board_members_role_chk" CHECK ("ops"."board_members"."role" in ('owner','editor','viewer'))
);
--> statement-breakpoint
ALTER TABLE "ops"."board_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."boards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "boards_name_chk" CHECK (length("ops"."boards"."name") between 3 and 80),
	CONSTRAINT "boards_description_chk" CHECK (length("ops"."boards"."description") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "ops"."boards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_assignees" (
	"card_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_assignees_card_id_user_id_pk" PRIMARY KEY("card_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "ops"."card_assignees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"text_enc" text NOT NULL,
	"rank" text NOT NULL,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ops"."card_checklist_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_comment_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"comment_id" uuid NOT NULL,
	"body_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ops"."card_comment_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"body_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ops"."card_comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"kind" text NOT NULL,
	"from_value" text,
	"to_value" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ops"."card_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"card_id" uuid NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"storage_path" text NOT NULL,
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer,
	"sha256" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ops"."card_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_labels" (
	"card_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	CONSTRAINT "card_labels_card_id_label_id_pk" PRIMARY KEY("card_id","label_id")
);
--> statement-breakpoint
ALTER TABLE "ops"."card_labels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."card_watchers" (
	"card_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_watchers_card_id_user_id_pk" PRIMARY KEY("card_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "ops"."card_watchers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ops"."cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"board_id" uuid NOT NULL,
	"column_id" uuid NOT NULL,
	"rank" text NOT NULL,
	"title" text NOT NULL,
	"description_enc" text,
	"priority" text DEFAULT 'normal' NOT NULL,
	"start_date" date,
	"due_date" date,
	"completed_at" timestamp with time zone,
	"ticket_id" uuid,
	"due_notified_on" date,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "cards_title_chk" CHECK (length("ops"."cards"."title") between 3 and 140),
	CONSTRAINT "cards_priority_chk" CHECK ("ops"."cards"."priority" in ('low','normal','high','urgent'))
);
--> statement-breakpoint
ALTER TABLE "ops"."cards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ops"."board_columns" ADD CONSTRAINT "board_columns_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "ops"."boards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."board_labels" ADD CONSTRAINT "board_labels_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "ops"."boards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."board_members" ADD CONSTRAINT "board_members_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "ops"."boards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."board_members" ADD CONSTRAINT "board_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."boards" ADD CONSTRAINT "boards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_assignees" ADD CONSTRAINT "card_assignees_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "ops"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_assignees" ADD CONSTRAINT "card_assignees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_checklist_items" ADD CONSTRAINT "card_checklist_items_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "ops"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_checklist_items" ADD CONSTRAINT "card_checklist_items_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_comment_revisions" ADD CONSTRAINT "card_comment_revisions_comment_id_card_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "ops"."card_comments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_comments" ADD CONSTRAINT "card_comments_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "ops"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_comments" ADD CONSTRAINT "card_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_events" ADD CONSTRAINT "card_events_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "ops"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_events" ADD CONSTRAINT "card_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_files" ADD CONSTRAINT "card_files_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "ops"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_files" ADD CONSTRAINT "card_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_labels" ADD CONSTRAINT "card_labels_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "ops"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_labels" ADD CONSTRAINT "card_labels_label_id_board_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "ops"."board_labels"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_watchers" ADD CONSTRAINT "card_watchers_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "ops"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."card_watchers" ADD CONSTRAINT "card_watchers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."cards" ADD CONSTRAINT "cards_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "ops"."boards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."cards" ADD CONSTRAINT "cards_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ops"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."cards" ADD CONSTRAINT "cards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "core"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ops"."cards" ADD CONSTRAINT "cards_column_of_board_fk" FOREIGN KEY ("board_id","column_id") REFERENCES "ops"."board_columns"("board_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_labels_board_idx" ON "ops"."board_labels" USING btree ("board_id");--> statement-breakpoint
CREATE INDEX "board_members_user_idx" ON "ops"."board_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "card_assignees_user_idx" ON "ops"."card_assignees" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "card_checklist_items_card_idx" ON "ops"."card_checklist_items" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "card_comment_revisions_idx" ON "ops"."card_comment_revisions" USING btree ("comment_id","created_at");--> statement-breakpoint
CREATE INDEX "card_comments_card_idx" ON "ops"."card_comments" USING btree ("card_id","created_at");--> statement-breakpoint
CREATE INDEX "card_events_card_idx" ON "ops"."card_events" USING btree ("card_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "card_files_path_idx" ON "ops"."card_files" USING btree ("storage_path");--> statement-breakpoint
CREATE INDEX "card_files_card_idx" ON "ops"."card_files" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "cards_board_idx" ON "ops"."cards" USING btree ("board_id","column_id","rank");--> statement-breakpoint
CREATE INDEX "cards_due_idx" ON "ops"."cards" USING btree ("due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "cards_live_ticket_idx" ON "ops"."cards" USING btree ("ticket_id") WHERE "ops"."cards"."ticket_id" is not null and "ops"."cards"."archived_at" is null;