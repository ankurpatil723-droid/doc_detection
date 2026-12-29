-- FIR Management Module: fir_records table linked to cases, profiles, documents, and audit_logs
CREATE TABLE IF NOT EXISTS public.fir_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fir_number TEXT NOT NULL UNIQUE,
  case_id UUID REFERENCES public.cases(id) ON DELETE CASCADE,
  police_station TEXT NOT NULL,
  incident_date DATE NOT NULL,
  reporting_date DATE NOT NULL,
  incident_category TEXT NOT NULL CHECK (
    incident_category IN (
      'Theft',
      'Cybercrime',
      'Financial Fraud',
      'Missing Person',
      'Property Dispute',
      'Document Forgery',
      'Other'
    )
  ),
  incident_location TEXT NOT NULL,
  complainant_name TEXT NOT NULL,
  complainant_contact TEXT NOT NULL,
  incident_description TEXT NOT NULL,
  legal_sections TEXT,
  assigned_investigator_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_investigator_name TEXT,
  status TEXT NOT NULL DEFAULT 'REGISTERED' CHECK (
    status IN ('REGISTERED', 'UNDER_INVESTIGATION', 'CHARGESHEET_FILED', 'CLOSED')
  ),
  fir_document_id UUID REFERENCES public.documents(id) ON DELETE SET NULL,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fir_records_fir_number ON public.fir_records(fir_number);
CREATE INDEX IF NOT EXISTS idx_fir_records_police_station ON public.fir_records(police_station);
CREATE INDEX IF NOT EXISTS idx_fir_records_category ON public.fir_records(incident_category);
CREATE INDEX IF NOT EXISTS idx_fir_records_status ON public.fir_records(status);
CREATE INDEX IF NOT EXISTS idx_fir_records_case_id ON public.fir_records(case_id);
CREATE INDEX IF NOT EXISTS idx_fir_records_is_demo ON public.fir_records(is_demo);
CREATE INDEX IF NOT EXISTS idx_fir_records_investigator ON public.fir_records(assigned_investigator_id);

ALTER TABLE public.fir_records ENABLE ROW LEVEL SECURITY;

-- Policy: Authenticated users can view demo FIRs or FIRs for cases they are assigned to (or if ADMIN/SUPERVISOR)
DROP POLICY IF EXISTS "fir_records_select_authorized" ON public.fir_records;
CREATE POLICY "fir_records_select_authorized"
  ON public.fir_records
  FOR SELECT
  TO authenticated
  USING (
    is_demo = true
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND UPPER(p.role) IN ('ADMIN', 'SUPERVISOR')
    )
    OR EXISTS (
      SELECT 1 FROM public.case_assignments ca
      WHERE ca.case_id = fir_records.case_id
        AND ca.user_id = auth.uid()
    )
  );

-- Policy: Only authorized roles can insert FIRs (and never mark non-admin demo inserts)
DROP POLICY IF EXISTS "fir_records_insert_authorized" ON public.fir_records;
CREATE POLICY "fir_records_insert_authorized"
  ON public.fir_records
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND UPPER(p.role) IN ('ADMIN', 'SUPERVISOR', 'INVESTIGATOR', 'COURT_REGISTRAR')
    )
  );

-- Policy: Prevent unauthorized editing; only ADMIN, SUPERVISOR, or assigned INVESTIGATOR can update
DROP POLICY IF EXISTS "fir_records_update_authorized" ON public.fir_records;
CREATE POLICY "fir_records_update_authorized"
  ON public.fir_records
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND UPPER(p.role) IN ('ADMIN', 'SUPERVISOR')
    )
    OR (
      assigned_investigator_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND UPPER(p.role) = 'INVESTIGATOR'
      )
    )
  );
