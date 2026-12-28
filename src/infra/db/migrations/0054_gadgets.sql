-- 0054: gadget lifecycle register (lent-money-and-gadgets.md, D-LG2/D-LG3). Class B, additive only.
-- Independent island: nothing in the ledger, Wallet sync, net worth or the journal reads these tables.
CREATE TABLE gadgets (
	id text PRIMARY KEY NOT NULL,
	user_id text NOT NULL REFERENCES user(id) ON DELETE cascade,
	name text NOT NULL,
	category text NOT NULL,
	purchased_on text NOT NULL,
	price_minor integer NOT NULL,
	currency text DEFAULT 'INR' NOT NULL,
	life_months integer NOT NULL,
	warranty_until text,
	status text DEFAULT 'ACTIVE' NOT NULL,
	retired_on text,
	resale_minor integer,
	note text,
	created_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
	updated_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
	deleted_at integer,
	CONSTRAINT gadgets_name_check CHECK(length(trim(name)) BETWEEN 1 AND 80),
	CONSTRAINT gadgets_category_check CHECK(category IN ('PHONE','LAPTOP_PC','TABLET','MONITOR','TV','AUDIO','WATCH','ACCESSORY','FRIDGE','WASHING_MACHINE','MICROWAVE','AC','AIR_COOLER','WATER_HEATER','FAN','VACUUM','KITCHEN_SMALL','FURNITURE','OTHER')),
	CONSTRAINT gadgets_date_check CHECK(length(purchased_on) = 10 AND date(purchased_on, '+0 days') IS purchased_on AND (warranty_until IS NULL OR date(warranty_until, '+0 days') IS warranty_until) AND (retired_on IS NULL OR date(retired_on, '+0 days') IS retired_on)),
	CONSTRAINT gadgets_amounts_check CHECK(typeof(price_minor) = 'integer' AND price_minor > 0 AND (resale_minor IS NULL OR (typeof(resale_minor) = 'integer' AND resale_minor >= 0))),
	CONSTRAINT gadgets_life_check CHECK(typeof(life_months) = 'integer' AND life_months BETWEEN 1 AND 600),
	CONSTRAINT gadgets_currency_check CHECK(currency = 'INR'),
	CONSTRAINT gadgets_status_check CHECK((status = 'ACTIVE' AND retired_on IS NULL AND resale_minor IS NULL) OR (status = 'RETIRED' AND retired_on IS NOT NULL AND resale_minor IS NULL) OR (status = 'SOLD' AND retired_on IS NOT NULL)),
	CONSTRAINT gadgets_note_check CHECK(note IS NULL OR length(note) <= 500)
);
--> statement-breakpoint
CREATE INDEX gadgets_user_live_idx ON gadgets (user_id,deleted_at,purchased_on DESC);
--> statement-breakpoint
CREATE TABLE gadget_costs (
	id text PRIMARY KEY NOT NULL,
	user_id text NOT NULL REFERENCES user(id) ON DELETE cascade,
	gadget_id text NOT NULL REFERENCES gadgets(id) ON DELETE cascade,
	kind text NOT NULL,
	occurred_on text NOT NULL,
	amount_minor integer NOT NULL,
	currency text DEFAULT 'INR' NOT NULL,
	note text,
	created_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
	updated_at integer DEFAULT (unixepoch() * 1000) NOT NULL,
	deleted_at integer,
	CONSTRAINT gadget_costs_kind_check CHECK(kind IN ('ACCESSORY','REPAIR')),
	CONSTRAINT gadget_costs_date_check CHECK(length(occurred_on) = 10 AND date(occurred_on, '+0 days') IS occurred_on),
	CONSTRAINT gadget_costs_amount_check CHECK(typeof(amount_minor) = 'integer' AND amount_minor > 0),
	CONSTRAINT gadget_costs_currency_check CHECK(currency = 'INR'),
	CONSTRAINT gadget_costs_note_check CHECK(note IS NULL OR length(note) <= 500)
);
--> statement-breakpoint
CREATE INDEX gadget_costs_gadget_idx ON gadget_costs (user_id,gadget_id,deleted_at);
