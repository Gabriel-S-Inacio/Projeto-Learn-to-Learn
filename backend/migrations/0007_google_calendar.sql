CREATE TABLE google_calendar_connection (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  status varchar(20) NOT NULL DEFAULT 'DISCONNECTED' CHECK (status IN ('DISCONNECTED', 'CONNECTED', 'ERROR')),
  account_email text,
  calendar_id text,
  encrypted_tokens text,
  last_error_code varchar(64),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO google_calendar_connection(id) VALUES (1);

CREATE TABLE google_calendar_oauth_states (
  state_hash varchar(64) PRIMARY KEY,
  admin_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash varchar(64) NOT NULL,
  encrypted_verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX google_calendar_oauth_expiry_idx ON google_calendar_oauth_states(expires_at);

-- No booking FK: student cancellation deletes bookings; queued event removal must survive it.
CREATE TABLE google_calendar_events (
  booking_id integer PRIMARY KEY,
  event_id varchar(64) NOT NULL UNIQUE,
  calendar_id text NOT NULL,
  desired_status varchar(16) NOT NULL CHECK (desired_status IN ('ACTIVE', 'CANCELLED')),
  payload jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  synced_revision integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code varchar(64),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX google_calendar_pending_idx ON google_calendar_events(next_attempt_at) WHERE revision > synced_revision;

CREATE TABLE google_calendar_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id integer,
  booking_id integer,
  action varchar(32) NOT NULL,
  status varchar(16) NOT NULL,
  failure_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
