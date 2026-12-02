CREATE TABLE `listingtemplate` (
	`id` text PRIMARY KEY,
	`partner_id` text NOT NULL,
	`name` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`channel` text NOT NULL,
	`promo_format` text,
	`original_price` integer,
	`discounted_price` integer,
	`halal` text NOT NULL,
	`category` text NOT NULL,
	`allergens` text NOT NULL,
	`hygienist` integer NOT NULL,
	`note` text,
	`image_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_listingtemplate_partner_id_user_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE INDEX `listingtemplate_partner_id_created_at_idx` ON `listingtemplate` (`partner_id`,`created_at`);