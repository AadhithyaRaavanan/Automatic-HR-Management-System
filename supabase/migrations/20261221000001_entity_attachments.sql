-- Reusable Attachment Metadata Table ("files in storage/Drive, metadata in DB")
CREATE TABLE IF NOT EXISTS public.entity_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (
    entity_type IN (
      'onboarding_document',
      'employee_certificate',
      'regularization_request',
      'leave_request',
      'task',
      'task_attachment'
    )
  ),
  entity_id text NOT NULL,
  doc_type text,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  file_size bigint NOT NULL CHECK (file_size >= 0),
  storage_provider text NOT NULL DEFAULT 'supabase_storage' CHECK (
    storage_provider IN ('supabase_storage', 'google_drive')
  ),
  external_file_id text NOT NULL,
  file_url text,
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  verification_status text NOT NULL DEFAULT 'unverified' CHECK (
    verification_status IN ('unverified', 'verified', 'rejected')
  ),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_entity_attachments_org_entity
  ON public.entity_attachments (organization_id, entity_type, entity_id, created_at DESC);

ALTER TABLE public.entity_attachments ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'entity_attachments'
      AND policyname = 'entity_attachments_org_read'
  ) THEN
    CREATE POLICY entity_attachments_org_read
      ON public.entity_attachments
      FOR SELECT
      USING (
        EXISTS (
          SELECT 1 FROM public.organization_members om
          WHERE om.organization_id = entity_attachments.organization_id
            AND om.user_id = auth.uid()
            AND om.status = 'active'
            AND (
              om.role IN ('admin', 'hr')
              OR entity_attachments.uploaded_by = auth.uid()
              OR entity_attachments.entity_id = auth.uid()::text
              OR entity_attachments.entity_type = 'task_attachment'
            )
        )
      );
  END IF;
END $$;
