CREATE TABLE `review` (
	`id` text PRIMARY KEY,
	`reservation_id` text UNIQUE,
	`distribution_id` text UNIQUE,
	`listing_id` text NOT NULL,
	`partner_id` text NOT NULL,
	`author_id` text NOT NULL,
	`rating` integer NOT NULL,
	`comment` text,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_review_reservation_id_reservation_id_fk` FOREIGN KEY (`reservation_id`) REFERENCES `reservation`(`id`),
	CONSTRAINT `fk_review_distribution_id_distribution_id_fk` FOREIGN KEY (`distribution_id`) REFERENCES `distribution`(`id`),
	CONSTRAINT `fk_review_listing_id_listing_id_fk` FOREIGN KEY (`listing_id`) REFERENCES `listing`(`id`),
	CONSTRAINT `fk_review_partner_id_user_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_review_author_id_user_id_fk` FOREIGN KEY (`author_id`) REFERENCES `user`(`id`),
	CONSTRAINT "review_target_check" CHECK(("reservation_id" IS NOT NULL) + ("distribution_id" IS NOT NULL) = 1)
);
--> statement-breakpoint
ALTER TABLE `distribution` ADD `review_id` text REFERENCES review(id);--> statement-breakpoint
ALTER TABLE `listing` ADD `rating_sum` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `listing` ADD `review_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `reservation` ADD `cancelled_by_id` text REFERENCES user(id);--> statement-breakpoint
ALTER TABLE `reservation` ADD `review_id` text REFERENCES review(id);--> statement-breakpoint
CREATE INDEX `review_listing_id_created_at_idx` ON `review` (`listing_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `review_partner_id_created_at_idx` ON `review` (`partner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `review_author_id_created_at_idx` ON `review` (`author_id`,`created_at`);