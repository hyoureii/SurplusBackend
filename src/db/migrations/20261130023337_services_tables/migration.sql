CREATE TABLE `auditlog` (
	`id` text PRIMARY KEY,
	`actor_id` text NOT NULL,
	`action` text NOT NULL,
	`resource` text NOT NULL,
	`resource_id` text,
	`metadata` text,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_auditlog_actor_id_user_id_fk` FOREIGN KEY (`actor_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `distribution` (
	`id` text PRIMARY KEY,
	`listing_id` text NOT NULL,
	`partner_id` text NOT NULL,
	`recipient_id` text NOT NULL,
	`volunteer_id` text,
	`status` text DEFAULT 'open' NOT NULL,
	`accepted_at` integer,
	`picked_up_at` integer,
	`delivered_at` integer,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_distribution_listing_id_listing_id_fk` FOREIGN KEY (`listing_id`) REFERENCES `listing`(`id`),
	CONSTRAINT `fk_distribution_partner_id_user_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_distribution_recipient_id_user_id_fk` FOREIGN KEY (`recipient_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_distribution_volunteer_id_user_id_fk` FOREIGN KEY (`volunteer_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `donationquota` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`day` text NOT NULL,
	`used` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_donationquota_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `favorite` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`partner_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_favorite_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_favorite_partner_id_user_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `kyc` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`requested_role` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`rejection_reason` text,
	`reviewed_at` integer,
	`reviewed_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_kyc_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_kyc_reviewed_by_user_id_fk` FOREIGN KEY (`reviewed_by`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `kycdocument` (
	`id` text PRIMARY KEY,
	`kyc_id` text NOT NULL,
	`doc_type` text NOT NULL,
	`r2_key` text NOT NULL,
	`mime_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_kycdocument_kyc_id_kyc_id_fk` FOREIGN KEY (`kyc_id`) REFERENCES `kyc`(`id`)
);
--> statement-breakpoint
CREATE TABLE `listing` (
	`id` text PRIMARY KEY,
	`partner_id` text NOT NULL,
	`name` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`channel` text NOT NULL,
	`promo_format` text,
	`original_price` integer,
	`discounted_price` integer,
	`remaining_qty` integer NOT NULL,
	`safe_until` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`halal` text NOT NULL,
	`category` text NOT NULL,
	`allergens` text NOT NULL,
	`hygienist` integer NOT NULL,
	`note` text,
	`image_key` text NOT NULL,
	`converted_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_listing_partner_id_user_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `location` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`label` text,
	`address` text NOT NULL,
	`lat` real NOT NULL,
	`lng` real NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_location_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `notificationdevice` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_notificationdevice_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `notificationpreference` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL UNIQUE,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_notificationpreference_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `ordersequence` (
	`scope` text PRIMARY KEY,
	`next_number` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `payment` (
	`id` text PRIMARY KEY,
	`reservation_id` text NOT NULL UNIQUE,
	`xendit_session_id` text NOT NULL UNIQUE,
	`gross_amount` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`xendit_payment_id` text,
	`raw_payload` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_payment_reservation_id_reservation_id_fk` FOREIGN KEY (`reservation_id`) REFERENCES `reservation`(`id`)
);
--> statement-breakpoint
CREATE TABLE `pin` (
	`id` text PRIMARY KEY,
	`reservation_id` text NOT NULL UNIQUE,
	`pin_hash` text NOT NULL,
	`locked` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_pin_reservation_id_reservation_id_fk` FOREIGN KEY (`reservation_id`) REFERENCES `reservation`(`id`)
);
--> statement-breakpoint
CREATE TABLE `receipt` (
	`id` text PRIMARY KEY,
	`reservation_id` text NOT NULL UNIQUE,
	`partner_id` text NOT NULL,
	`consumer_id` text NOT NULL,
	`order_code` text NOT NULL,
	`title` text NOT NULL,
	`qty` integer NOT NULL,
	`total_amount` integer NOT NULL,
	`issued_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_receipt_reservation_id_reservation_id_fk` FOREIGN KEY (`reservation_id`) REFERENCES `reservation`(`id`),
	CONSTRAINT `fk_receipt_partner_id_user_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_receipt_consumer_id_user_id_fk` FOREIGN KEY (`consumer_id`) REFERENCES `user`(`id`)
);
--> statement-breakpoint
CREATE TABLE `reservation` (
	`id` text PRIMARY KEY,
	`order_code` text NOT NULL UNIQUE,
	`listing_id` text NOT NULL,
	`partner_id` text NOT NULL,
	`consumer_id` text NOT NULL,
	`qty` integer NOT NULL,
	`total_price` integer NOT NULL,
	`pickup_by` integer NOT NULL,
	`location_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`payment_id` text,
	`pin_id` text,
	`receipt_id` text,
	`pin_attempts` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT `fk_reservation_listing_id_listing_id_fk` FOREIGN KEY (`listing_id`) REFERENCES `listing`(`id`),
	CONSTRAINT `fk_reservation_partner_id_user_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_reservation_consumer_id_user_id_fk` FOREIGN KEY (`consumer_id`) REFERENCES `user`(`id`),
	CONSTRAINT `fk_reservation_location_id_location_id_fk` FOREIGN KEY (`location_id`) REFERENCES `location`(`id`),
	CONSTRAINT `fk_reservation_payment_id_payment_id_fk` FOREIGN KEY (`payment_id`) REFERENCES `payment`(`id`),
	CONSTRAINT `fk_reservation_pin_id_pin_id_fk` FOREIGN KEY (`pin_id`) REFERENCES `pin`(`id`),
	CONSTRAINT `fk_reservation_receipt_id_receipt_id_fk` FOREIGN KEY (`receipt_id`) REFERENCES `receipt`(`id`)
);
--> statement-breakpoint
ALTER TABLE `user` ADD `last_known_lat` real;--> statement-breakpoint
ALTER TABLE `user` ADD `last_known_lng` real;--> statement-breakpoint
ALTER TABLE `user` ADD `last_known_at` integer;--> statement-breakpoint
CREATE INDEX `auditlog_created_at_idx` ON `auditlog` (`created_at`);--> statement-breakpoint
CREATE INDEX `auditlog_actor_id_idx` ON `auditlog` (`actor_id`);--> statement-breakpoint
CREATE INDEX `distribution_status_idx` ON `distribution` (`status`);--> statement-breakpoint
CREATE INDEX `distribution_volunteer_id_idx` ON `distribution` (`volunteer_id`);--> statement-breakpoint
CREATE INDEX `distribution_partner_id_idx` ON `distribution` (`partner_id`);--> statement-breakpoint
CREATE INDEX `distribution_recipient_id_idx` ON `distribution` (`recipient_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `donationquota_user_id_day_unique` ON `donationquota` (`user_id`,`day`);--> statement-breakpoint
CREATE UNIQUE INDEX `favorite_user_id_partner_id_unique` ON `favorite` (`user_id`,`partner_id`);--> statement-breakpoint
CREATE INDEX `kyc_user_id_idx` ON `kyc` (`user_id`);--> statement-breakpoint
CREATE INDEX `kyc_status_idx` ON `kyc` (`status`);--> statement-breakpoint
CREATE INDEX `kycdocument_kyc_id_idx` ON `kycdocument` (`kyc_id`);--> statement-breakpoint
CREATE INDEX `listing_status_channel_category_idx` ON `listing` (`status`,`channel`,`category`);--> statement-breakpoint
CREATE INDEX `listing_partner_id_idx` ON `listing` (`partner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `location_user_id_unique` ON `location` (`user_id`) WHERE "location"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `notificationdevice_user_id_token_unique` ON `notificationdevice` (`user_id`,`token`);--> statement-breakpoint
CREATE INDEX `reservation_consumer_id_status_idx` ON `reservation` (`consumer_id`,`status`);--> statement-breakpoint
CREATE INDEX `reservation_partner_id_status_idx` ON `reservation` (`partner_id`,`status`);--> statement-breakpoint
CREATE INDEX `reservation_listing_id_idx` ON `reservation` (`listing_id`);