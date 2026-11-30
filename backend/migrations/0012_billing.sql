CREATE TABLE billing_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK(id=1),
  enabled boolean NOT NULL DEFAULT false,
  pix_key varchar(200),
  followup_interval_days integer CHECK(followup_interval_days BETWEEN 1 AND 30),
  updated_by integer REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(NOT enabled OR (length(trim(pix_key))>0 AND pix_key IS NOT NULL AND followup_interval_days IS NOT NULL))
);
INSERT INTO billing_settings(id) VALUES(1);
CREATE TABLE billing_invoices (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  plan_id integer NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  plan_name varchar(120) NOT NULL,
  due_date date NOT NULL,
  amount_cents integer NOT NULL CHECK(amount_cents>0),
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  paid_by integer REFERENCES users(id) ON DELETE SET NULL,
  payment_note varchar(500),
  delinquent_at timestamptz,
  UNIQUE(user_id,due_date)
);
CREATE INDEX billing_invoices_open_idx ON billing_invoices(user_id,due_date) WHERE paid_at IS NULL;
CREATE TABLE billing_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id integer NOT NULL REFERENCES billing_invoices(id) ON DELETE RESTRICT,
  kind varchar(16) NOT NULL CHECK(kind IN ('REMINDER','DUE','FOLLOWUP')),
  attempt integer NOT NULL DEFAULT 0,
  event_date date NOT NULL,
  channel varchar(16) NOT NULL DEFAULT 'EMAIL' CHECK(channel='EMAIL'),
  status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SENT','FAILED','SKIPPED')),
  failure_code varchar(64),
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((kind='FOLLOWUP' AND attempt BETWEEN 1 AND 3) OR (kind<>'FOLLOWUP' AND attempt=0)),
  UNIQUE(invoice_id,kind,attempt)
);
CREATE TABLE billing_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id integer REFERENCES billing_invoices(id) ON DELETE RESTRICT,
  admin_id integer REFERENCES users(id) ON DELETE SET NULL,
  action varchar(16) NOT NULL CHECK(action IN ('CREATE','PAY','SETTINGS')),
  details jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
UPDATE lead_stages SET description='Novas reservas bloqueadas por inadimplência ou acompanhamento administrativo; aulas já confirmadas são preservadas.' WHERE code='DELINQUENT';
