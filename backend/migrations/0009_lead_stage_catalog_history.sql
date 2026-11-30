CREATE TABLE lead_stages (
  code lead_status PRIMARY KEY,
  name varchar(120) NOT NULL,
  position integer NOT NULL UNIQUE CHECK (position > 0),
  description text NOT NULL,
  enrolled boolean NOT NULL DEFAULT false
);
INSERT INTO lead_stages(code,name,position,description,enrolled) VALUES
  ('NEW','Novo lead',1,'Contato recebido, ainda sem atendimento.',false),
  ('INTERESTED','Contato realizado',2,'Contato ou cadastro realizado; interesse em acompanhamento.',false),
  ('SCHEDULED','Aula experimental agendada',3,'Aula experimental reservada pelo aluno.',false),
  ('TRIAL_COMPLETED','Aula experimental realizada',4,'Aula experimental concluída pelo professor.',false),
  ('PROPOSAL_PRESENTED','Plano apresentado',5,'Proposta de plano apresentada ao contato.',false),
  ('CONVERTED','Matriculado',6,'Matrícula confirmada pela administração.',true),
  ('DELINQUENT','Inadimplente/Abandono',7,'Matrícula em acompanhamento financeiro; cobrança e bloqueio dependem da gestão financeira.',true),
  ('LOST','Perdido',8,'Contato encerrado sem matrícula.',false);
ALTER TABLE leads ADD CONSTRAINT leads_stage_catalog_fk FOREIGN KEY (status) REFERENCES lead_stages(code);

CREATE TABLE lead_stage_transitions (
  from_stage lead_status NOT NULL REFERENCES lead_stages(code),
  to_stage lead_status NOT NULL REFERENCES lead_stages(code),
  kind varchar(16) NOT NULL CHECK (kind IN ('NORMAL','CORRECTION')),
  PRIMARY KEY (from_stage,to_stage,kind),
  CHECK (from_stage <> to_stage)
);
-- Preserve existing paths, including conversion directly after a completed trial.
INSERT INTO lead_stage_transitions(from_stage,to_stage,kind) VALUES
  ('NEW','INTERESTED','NORMAL'),('NEW','SCHEDULED','NORMAL'),('NEW','LOST','NORMAL'),
  ('INTERESTED','SCHEDULED','NORMAL'),('INTERESTED','LOST','NORMAL'),
  ('SCHEDULED','TRIAL_COMPLETED','NORMAL'),('SCHEDULED','LOST','NORMAL'),
  ('TRIAL_COMPLETED','PROPOSAL_PRESENTED','NORMAL'),('TRIAL_COMPLETED','CONVERTED','NORMAL'),('TRIAL_COMPLETED','LOST','NORMAL'),
  ('PROPOSAL_PRESENTED','CONVERTED','NORMAL'),('PROPOSAL_PRESENTED','LOST','NORMAL'),
  ('CONVERTED','DELINQUENT','NORMAL'),('DELINQUENT','CONVERTED','NORMAL'),
  ('CONVERTED','TRIAL_COMPLETED','CORRECTION'),('DELINQUENT','TRIAL_COMPLETED','CORRECTION'),
  ('LOST','NEW','CORRECTION'),('LOST','INTERESTED','CORRECTION'),('LOST','SCHEDULED','CORRECTION'),
  ('LOST','TRIAL_COMPLETED','CORRECTION'),('LOST','PROPOSAL_PRESENTED','CORRECTION');

CREATE TABLE lead_stage_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id integer NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  previous_status lead_status,
  new_status lead_status NOT NULL,
  origin varchar(32) NOT NULL CHECK (origin IN ('PUBLIC_FORM','REGISTRATION','BOOKING','LESSON_COMPLETED','MANUAL','CORRECTION','FINANCIAL','SYSTEM','MIGRATION')),
  changed_by integer REFERENCES users(id) ON DELETE SET NULL,
  reason text,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (previous_status IS DISTINCT FROM new_status)
);
CREATE INDEX lead_stage_history_lead_id_idx ON lead_stage_history(lead_id,id DESC);

-- Keep the previous correction audit intact and expose its existing records in the full history.
INSERT INTO lead_stage_history(lead_id,previous_status,new_status,origin,changed_by,reason,changed_at)
  SELECT lead_id,previous_status,new_status,'CORRECTION',changed_by,reason,changed_at
  FROM lead_status_changes ORDER BY changed_at,id;
-- A baseline records only the known state at migration, without inventing earlier transitions.
INSERT INTO lead_stage_history(lead_id,new_status,origin,reason)
  SELECT id,status,'MIGRATION','Estado existente na atualização do catálogo.' FROM leads;

CREATE FUNCTION record_lead_stage_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous lead_status;
BEGIN
  IF TG_OP = 'INSERT' THEN previous := NULL;
  ELSIF OLD.status IS NOT DISTINCT FROM NEW.status THEN RETURN NEW;
  ELSE previous := OLD.status;
  END IF;
  INSERT INTO lead_stage_history(lead_id,previous_status,new_status,origin,changed_by,reason)
    VALUES(NEW.id,previous,NEW.status,
      COALESCE(NULLIF(current_setting('learn_to_learn.lead_origin',true),''),'SYSTEM'),
      NULLIF(current_setting('learn_to_learn.lead_actor',true),'')::integer,
      NULLIF(current_setting('learn_to_learn.lead_reason',true),''));
  RETURN NEW;
END;
$$;
CREATE TRIGGER leads_stage_history_trigger AFTER INSERT OR UPDATE OF status ON leads
  FOR EACH ROW EXECUTE FUNCTION record_lead_stage_change();
