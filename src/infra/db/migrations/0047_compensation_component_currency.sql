ALTER TABLE `compensation_components` ADD `currency` text DEFAULT 'INR' NOT NULL CHECK(currency = 'INR');
