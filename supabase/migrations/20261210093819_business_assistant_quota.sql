-- Limit paid assistant calls per active user without exposing usage records.
BEGIN;

CREATE TABLE IF NOT EXISTS public.business_assistant_usage (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  usage_date date NOT NULL,
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0)
);
ALTER TABLE public.business_assistant_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.business_assistant_usage FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_business_assistant_request()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_limit integer := 40;
BEGIN
  IF v_user_id IS NULL OR NOT public.is_active_user() THEN
    RETURN false;
  END IF;

  INSERT INTO public.business_assistant_usage AS current_usage (user_id, usage_date, request_count)
  VALUES (v_user_id, (now() AT TIME ZONE 'UTC')::date, 1)
  ON CONFLICT (user_id) DO UPDATE
  SET usage_date = EXCLUDED.usage_date,
      request_count = CASE
        WHEN current_usage.usage_date = EXCLUDED.usage_date THEN current_usage.request_count + 1
        ELSE 1
      END
  WHERE current_usage.usage_date <> EXCLUDED.usage_date
     OR current_usage.request_count < v_limit;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_business_assistant_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_business_assistant_request() TO authenticated;

COMMIT;
