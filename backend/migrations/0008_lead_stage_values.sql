-- New enum values are committed before the catalog migration uses them.
ALTER TYPE lead_status ADD VALUE IF NOT EXISTS 'PROPOSAL_PRESENTED';
ALTER TYPE lead_status ADD VALUE IF NOT EXISTS 'DELINQUENT';
