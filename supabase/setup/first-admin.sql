-- One-time bootstrap. Run only in Supabase SQL Editor as the project owner.
-- 1. Apply 20261205161433_bingri_sme_core_20261205.sql first.
-- 2. Create the first Auth user in Authentication > Users.
-- 3. Replace the placeholder below with that exact email and run once.
-- This script refuses to run after any active administrator exists.
DO $$
DECLARE
  target_email text := lower(btrim('REPLACE_WITH_FIRST_ADMIN_EMAIL'));
  v_user_id uuid;
  v_full_name text;
  v_email_confirmed boolean;
BEGIN
  IF target_email = 'replace_with_first_admin_email' OR position('@' IN target_email) = 0 THEN
    RAISE EXCEPTION 'Replace target_email with the first administrator account email.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin' AND is_active = true) THEN
    RAISE EXCEPTION 'An active administrator already exists; first-admin bootstrap is one-time only.';
  END IF;

  SELECT id,
         left(coalesce(raw_user_meta_data ->> 'full_name', ''), 120),
         email_confirmed_at IS NOT NULL OR confirmed_at IS NOT NULL
  INTO v_user_id, v_full_name, v_email_confirmed
  FROM auth.users
  WHERE lower(email) = target_email;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'No Auth user found for the configured first administrator email.';
  END IF;
  IF NOT coalesce(v_email_confirmed, false) THEN
    RAISE EXCEPTION 'Confirm the first administrator email before running this bootstrap.';
  END IF;

  INSERT INTO public.profiles (id, email, full_name, role, is_active)
  VALUES (v_user_id, target_email, coalesce(v_full_name, ''), 'admin', true)
  ON CONFLICT (id) DO UPDATE SET
    email = excluded.email,
    role = 'admin',
    is_active = true;
END $$;
