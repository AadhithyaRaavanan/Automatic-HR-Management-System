-- Migration: 20261130000001_user_roles_delete_grants.sql
-- Fixes `permission denied for table user_roles` for Admins/Super Admins and server-side
-- service_role cleanup across both starter-table schemas and multi-tenant view schemas.

DO $$
DECLARE
    v_relkind CHAR;
BEGIN
    GRANT USAGE ON SCHEMA public TO service_role, authenticated;

    -- 1. public.organization_members (authoritative multi-tenant role store)
    SELECT c.relkind INTO v_relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'organization_members';

    IF v_relkind IN ('r', 'p') THEN
        GRANT ALL PRIVILEGES ON TABLE public.organization_members TO service_role;
        GRANT SELECT ON TABLE public.organization_members TO authenticated;

        ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS "organization_members_service_role_policy" ON public.organization_members;
        CREATE POLICY "organization_members_service_role_policy" ON public.organization_members
        FOR ALL TO service_role
        USING (true)
        WITH CHECK (true);
    END IF;

    -- 2. public.user_roles (legacy table OR read-only compatibility view)
    SELECT c.relkind INTO v_relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'user_roles';

    IF v_relkind IN ('r', 'p') THEN
        GRANT ALL PRIVILEGES ON TABLE public.user_roles TO service_role;
        GRANT SELECT ON TABLE public.user_roles TO authenticated;

        ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS "user_roles_service_role_policy" ON public.user_roles;
        CREATE POLICY "user_roles_service_role_policy" ON public.user_roles
        FOR ALL TO service_role
        USING (true)
        WITH CHECK (true);
    ELSIF v_relkind = 'v' THEN
        -- Read-only compatibility view over organization_members
        GRANT SELECT ON public.user_roles TO authenticated, service_role;
    END IF;
END
$$;
