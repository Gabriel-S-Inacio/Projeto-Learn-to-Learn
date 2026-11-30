CREATE TABLE plans (
  id serial PRIMARY KEY,
  name varchar(120) NOT NULL CHECK (length(trim(name)) > 0),
  kind varchar(16) NOT NULL CHECK (kind IN ('SINGLE','TERM')),
  period_months integer,
  lessons_per_week integer CHECK (lessons_per_week BETWEEN 1 AND 100),
  hours_per_week numeric(5,2) CHECK (hours_per_week > 0 AND hours_per_week <= 168),
  max_lesson_minutes integer NOT NULL DEFAULT 60 CHECK (max_lesson_minutes BETWEEN 30 AND 60),
  price_cents integer CHECK (price_cents >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind='SINGLE' AND period_months IS NULL AND lessons_per_week IS NULL AND hours_per_week IS NULL)
    OR (kind='TERM' AND period_months IS NOT NULL AND period_months IN (3,6,12)))
);
CREATE UNIQUE INDEX plans_name_unique ON plans(lower(trim(name)));
INSERT INTO plans(name,kind,period_months) VALUES
  ('Aula avulsa','SINGLE',NULL),('Trimestral','TERM',3),('Semestral','TERM',6),('Anual','TERM',12);

ALTER TABLE leads ADD COLUMN selected_plan_id integer REFERENCES plans(id) ON DELETE RESTRICT;
CREATE TABLE student_plans (
  user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  plan_id integer NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  snapshot jsonb NOT NULL,
  assigned_by integer REFERENCES users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE plan_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_id integer NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  admin_id integer REFERENCES users(id) ON DELETE SET NULL,
  previous_data jsonb,
  new_data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE lead_plan_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id integer NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  previous_plan_id integer REFERENCES plans(id) ON DELETE RESTRICT,
  new_plan_id integer REFERENCES plans(id) ON DELETE RESTRICT,
  plan_name varchar(120),
  assigned_to_student boolean NOT NULL DEFAULT false,
  admin_id integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lead_plan_history_lead_idx ON lead_plan_history(lead_id,id);

ALTER TABLE lead_stage_deliveries ADD COLUMN plan_name varchar(120);
-- Freeze the plan name at the stage transition, before a delayed send or catalog edit.
CREATE OR REPLACE FUNCTION queue_lead_stage_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.origin <> 'MIGRATION' THEN
    INSERT INTO lead_stage_deliveries(history_id,lead_id,stage,channel,subject,body,plan_name)
      SELECT NEW.id,NEW.lead_id,NEW.new_status,a.channel,a.subject,a.body,COALESCE(p.name,sp.snapshot->>'name')
      FROM lead_stage_automations a
      JOIN leads l ON l.id=NEW.lead_id
      LEFT JOIN plans p ON p.id=l.selected_plan_id
      LEFT JOIN student_plans sp ON sp.user_id=l.converted_user_id
      WHERE a.stage=NEW.new_status AND a.enabled
      ON CONFLICT(history_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
