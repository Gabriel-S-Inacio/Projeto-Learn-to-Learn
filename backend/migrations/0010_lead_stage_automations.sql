ALTER TABLE leads
  ADD COLUMN message_consent boolean NOT NULL DEFAULT false,
  ADD COLUMN message_consent_email_hash varchar(64),
  ADD COLUMN message_consent_at timestamptz,
  ADD COLUMN message_consent_reason text,
  ADD COLUMN message_consent_by integer REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN message_unsubscribed_at timestamptz;

CREATE TABLE lead_stage_automations (
  stage lead_status PRIMARY KEY REFERENCES lead_stages(code),
  enabled boolean NOT NULL DEFAULT false,
  channel varchar(16) NOT NULL DEFAULT 'EMAIL' CHECK (channel = 'EMAIL'),
  subject varchar(200) NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  updated_by integer REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (length(trim(subject)) > 0 AND length(trim(body)) > 0))
);
INSERT INTO lead_stage_automations(stage) SELECT code FROM lead_stages;

CREATE TABLE lead_automation_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  stage lead_status NOT NULL REFERENCES lead_stages(code),
  admin_id integer REFERENCES users(id) ON DELETE SET NULL,
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE lead_message_consent_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id integer NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  actor_id integer REFERENCES users(id) ON DELETE SET NULL,
  consent boolean NOT NULL,
  source varchar(16) NOT NULL CHECK (source IN ('ADMIN','CONTACT')),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE lead_stage_deliveries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  history_id bigint NOT NULL UNIQUE REFERENCES lead_stage_history(id) ON DELETE RESTRICT,
  lead_id integer NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  stage lead_status NOT NULL REFERENCES lead_stages(code),
  channel varchar(16) NOT NULL DEFAULT 'EMAIL' CHECK (channel = 'EMAIL'),
  subject varchar(200) NOT NULL,
  body text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED','SKIPPED')),
  provider varchar(32) NOT NULL DEFAULT 'resend',
  failure_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX lead_stage_deliveries_pending_idx ON lead_stage_deliveries(id) WHERE status='PENDING';

CREATE FUNCTION queue_lead_stage_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.origin <> 'MIGRATION' THEN
    INSERT INTO lead_stage_deliveries(history_id,lead_id,stage,channel,subject,body)
      SELECT NEW.id,NEW.lead_id,NEW.new_status,channel,subject,body
      FROM lead_stage_automations WHERE stage=NEW.new_status AND enabled
      ON CONFLICT(history_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER lead_stage_message_trigger AFTER INSERT ON lead_stage_history
  FOR EACH ROW EXECUTE FUNCTION queue_lead_stage_message();
