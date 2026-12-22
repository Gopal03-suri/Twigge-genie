ALTER TABLE "dishes" DROP CONSTRAINT "dishes_spice_level_range";--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_spice_level_range" CHECK ("dishes"."spice_level" BETWEEN 0 AND 5);