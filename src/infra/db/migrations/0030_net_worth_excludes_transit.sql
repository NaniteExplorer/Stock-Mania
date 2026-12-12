-- Net worth no longer counts `Assets:Transfers in Transit` (decision 2026-12-12,
-- _architecture/requirements/net-worth-exclude-transit.md). The month-end
-- snapshots are a rebuildable cache computed under the old rule, so they are
-- cleared and recomputed from the journal on next read. Nothing is lost.
DELETE FROM `net_worth_snapshots`;
