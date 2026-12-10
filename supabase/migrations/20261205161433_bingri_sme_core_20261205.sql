-- Bingri SME core for a single Supabase project / one organisation.
-- Review existing objects before applying. The migration does not copy or delete
-- records from the legacy browser-only IndexedDB database. Business DELETE is not
-- granted; sales/credit transactions are written through validated RPCs.

BEGIN;

DO $$ BEGIN
  CREATE TYPE public.app_role AS ENUM ('admin', 'responsible', 'employee');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL DEFAULT '',
  full_name text NOT NULL DEFAULT '' CHECK (char_length(full_name) <= 120),
  role public.app_role NOT NULL DEFAULT 'employee',
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  invited_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  invited_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_uidx ON public.profiles (lower(email)) WHERE email <> '';

CREATE TABLE IF NOT EXISTS public.company_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  company_name text NOT NULL DEFAULT 'Mon entreprise' CHECK (char_length(btrim(company_name)) BETWEEN 1 AND 120),
  currency_label text NOT NULL DEFAULT 'FCFA' CHECK (char_length(btrim(currency_label)) BETWEEN 1 AND 12),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
INSERT INTO public.company_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  reference text NOT NULL CHECK (char_length(btrim(reference)) BETWEEN 1 AND 80),
  purchase_price numeric(18,2) NOT NULL CHECK (purchase_price >= 0),
  selling_price numeric(18,2) NOT NULL CHECK (selling_price > 0),
  quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  low_stock_threshold integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS products_reference_lower_uidx ON public.products (lower(reference));
CREATE INDEX IF NOT EXISTS products_name_idx ON public.products (lower(name));

CREATE TABLE IF NOT EXISTS public.clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  phone text CHECK (phone IS NULL OR char_length(phone) <= 40),
  email text CHECK (email IS NULL OR char_length(email) <= 254),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clients_name_idx ON public.clients (lower(name));
CREATE INDEX IF NOT EXISTS clients_phone_idx ON public.clients (phone);

CREATE TABLE IF NOT EXISTS public.sales (
  id uuid PRIMARY KEY,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  client_name text CHECK (client_name IS NULL OR char_length(client_name) <= 160),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  product_name text NOT NULL CHECK (char_length(product_name) <= 160),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(18,2) NOT NULL CHECK (unit_price > 0),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'mobile_money', 'credit')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
-- Also add the optimistic-concurrency columns when this migration is reapplied
-- over an earlier sales table created before sale editing was introduced.
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS sales_occurred_idx ON public.sales (occurred_at DESC);
CREATE INDEX IF NOT EXISTS sales_client_idx ON public.sales (client_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS sales_product_idx ON public.sales (product_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL UNIQUE REFERENCES public.sales(id) ON DELETE RESTRICT,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  client_name text CHECK (client_name IS NULL OR char_length(client_name) <= 160),
  initial_amount numeric(18,2) NOT NULL CHECK (initial_amount > 0),
  paid_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0 AND paid_amount <= initial_amount),
  remaining_amount numeric(18,2) GENERATED ALWAYS AS (initial_amount - paid_amount) STORED,
  status text GENERATED ALWAYS AS (CASE WHEN paid_amount = initial_amount THEN 'paid' ELSE 'pending' END) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS credits_status_created_idx ON public.credits (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.credit_payments (
  id uuid PRIMARY KEY,
  credit_id uuid NOT NULL REFERENCES public.credits(id) ON DELETE RESTRICT,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS credit_payments_credit_time_idx ON public.credit_payments (credit_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.expenses (
  id uuid PRIMARY KEY,
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 240),
  category text NOT NULL CHECK (char_length(btrim(category)) BETWEEN 1 AND 80),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  expense_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS expenses_date_idx ON public.expenses (expense_date DESC);
CREATE INDEX IF NOT EXISTS expenses_category_idx ON public.expenses (category);

-- Server stamps ownership on creates; ordinary users cannot spoof or rewrite it.
CREATE OR REPLACE FUNCTION public.stamp_business_row()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.created_by := auth.uid();
  NEW.created_at := now();
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_business_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'immutable_business_identity' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.touch_business_row()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_touch_updated_at ON public.profiles;
CREATE TRIGGER profiles_touch_updated_at BEFORE UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.touch_business_row();
DROP TRIGGER IF EXISTS company_settings_touch_updated_at ON public.company_settings;
CREATE TRIGGER company_settings_touch_updated_at BEFORE UPDATE ON public.company_settings
FOR EACH ROW EXECUTE FUNCTION public.touch_business_row();
DROP TRIGGER IF EXISTS products_stamp_created_by ON public.products;
CREATE TRIGGER products_stamp_created_by BEFORE INSERT ON public.products
FOR EACH ROW EXECUTE FUNCTION public.stamp_business_row();
DROP TRIGGER IF EXISTS products_preserve_identity ON public.products;
CREATE TRIGGER products_preserve_identity BEFORE UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.protect_business_identity();
DROP TRIGGER IF EXISTS products_touch_updated_at ON public.products;
CREATE TRIGGER products_touch_updated_at BEFORE UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.touch_business_row();
DROP TRIGGER IF EXISTS clients_stamp_created_by ON public.clients;
CREATE TRIGGER clients_stamp_created_by BEFORE INSERT ON public.clients
FOR EACH ROW EXECUTE FUNCTION public.stamp_business_row();
DROP TRIGGER IF EXISTS clients_preserve_identity ON public.clients;
CREATE TRIGGER clients_preserve_identity BEFORE UPDATE ON public.clients
FOR EACH ROW EXECUTE FUNCTION public.protect_business_identity();
DROP TRIGGER IF EXISTS clients_touch_updated_at ON public.clients;
CREATE TRIGGER clients_touch_updated_at BEFORE UPDATE ON public.clients
FOR EACH ROW EXECUTE FUNCTION public.touch_business_row();
DROP TRIGGER IF EXISTS sales_touch_updated_at ON public.sales;
CREATE TRIGGER sales_touch_updated_at BEFORE UPDATE ON public.sales
FOR EACH ROW EXECUTE FUNCTION public.touch_business_row();
DROP TRIGGER IF EXISTS credits_touch_updated_at ON public.credits;
CREATE TRIGGER credits_touch_updated_at BEFORE UPDATE ON public.credits
FOR EACH ROW EXECUTE FUNCTION public.touch_business_row();
DROP TRIGGER IF EXISTS expenses_stamp_created_by ON public.expenses;
CREATE TRIGGER expenses_stamp_created_by BEFORE INSERT ON public.expenses
FOR EACH ROW EXECUTE FUNCTION public.stamp_business_row();
DROP TRIGGER IF EXISTS expenses_preserve_identity ON public.expenses;
CREATE TRIGGER expenses_preserve_identity BEFORE UPDATE ON public.expenses
FOR EACH ROW EXECUTE FUNCTION public.protect_business_identity();
DROP TRIGGER IF EXISTS expenses_touch_updated_at ON public.expenses;
CREATE TRIGGER expenses_touch_updated_at BEFORE UPDATE ON public.expenses
FOR EACH ROW EXECUTE FUNCTION public.touch_business_row();

-- New Auth accounts are inactive employees until an administrator approves an invitation.
-- Only the owner bootstrap grants the initial administrator role.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role, is_active)
  VALUES (
    NEW.id,
    coalesce(NEW.email, ''),
    left(coalesce(NEW.raw_user_meta_data ->> 'full_name', ''), 120),
    'employee',
    false
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS on_auth_user_created_bingri ON auth.users;
CREATE TRIGGER on_auth_user_created_bingri AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = auth.uid() AND p.is_active = true AND p.role = 'admin'
  );
$$;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_select_self_or_admin ON public.profiles;
CREATE POLICY profiles_select_self_or_admin ON public.profiles FOR SELECT TO authenticated
USING (id = auth.uid() OR public.is_admin());
DROP POLICY IF EXISTS company_settings_select_active ON public.company_settings;
CREATE POLICY company_settings_select_active ON public.company_settings FOR SELECT TO authenticated
USING (public.is_active_user());
DROP POLICY IF EXISTS company_settings_update_admin ON public.company_settings;
CREATE POLICY company_settings_update_admin ON public.company_settings FOR UPDATE TO authenticated
USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS products_select_active ON public.products;
CREATE POLICY products_select_active ON public.products FOR SELECT TO authenticated USING (public.is_active_user());
DROP POLICY IF EXISTS products_insert_active ON public.products;
CREATE POLICY products_insert_active ON public.products FOR INSERT TO authenticated WITH CHECK (public.is_active_user() AND created_by = auth.uid());
DROP POLICY IF EXISTS products_update_active ON public.products;
CREATE POLICY products_update_active ON public.products FOR UPDATE TO authenticated USING (public.is_active_user()) WITH CHECK (public.is_active_user());
DROP POLICY IF EXISTS products_delete_active ON public.products;

DROP POLICY IF EXISTS clients_select_active ON public.clients;
CREATE POLICY clients_select_active ON public.clients FOR SELECT TO authenticated USING (public.is_active_user());
DROP POLICY IF EXISTS clients_insert_active ON public.clients;
CREATE POLICY clients_insert_active ON public.clients FOR INSERT TO authenticated WITH CHECK (public.is_active_user() AND created_by = auth.uid());
DROP POLICY IF EXISTS clients_update_active ON public.clients;
CREATE POLICY clients_update_active ON public.clients FOR UPDATE TO authenticated USING (public.is_active_user()) WITH CHECK (public.is_active_user());
DROP POLICY IF EXISTS clients_delete_active ON public.clients;

DROP POLICY IF EXISTS sales_select_active ON public.sales;
CREATE POLICY sales_select_active ON public.sales FOR SELECT TO authenticated USING (public.is_active_user());
DROP POLICY IF EXISTS credits_select_active ON public.credits;
CREATE POLICY credits_select_active ON public.credits FOR SELECT TO authenticated USING (public.is_active_user());
DROP POLICY IF EXISTS credit_payments_select_active ON public.credit_payments;
CREATE POLICY credit_payments_select_active ON public.credit_payments FOR SELECT TO authenticated USING (public.is_active_user());

DROP POLICY IF EXISTS expenses_select_active ON public.expenses;
CREATE POLICY expenses_select_active ON public.expenses FOR SELECT TO authenticated USING (public.is_active_user());
DROP POLICY IF EXISTS expenses_insert_active ON public.expenses;
CREATE POLICY expenses_insert_active ON public.expenses FOR INSERT TO authenticated WITH CHECK (public.is_active_user() AND created_by = auth.uid());
DROP POLICY IF EXISTS expenses_update_active ON public.expenses;
CREATE POLICY expenses_update_active ON public.expenses FOR UPDATE TO authenticated USING (public.is_active_user()) WITH CHECK (public.is_active_user());
DROP POLICY IF EXISTS expenses_delete_active ON public.expenses;

REVOKE ALL ON public.profiles, public.company_settings, public.products, public.clients,
  public.sales, public.credits, public.credit_payments, public.expenses FROM anon, authenticated;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON public.profiles, public.company_settings, public.sales, public.credits, public.credit_payments TO authenticated;
GRANT INSERT, UPDATE ON public.products, public.clients, public.expenses TO authenticated;
REVOKE DELETE ON public.products, public.clients, public.expenses FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_sale(
  p_sale_id uuid,
  p_client_id uuid,
  p_client_name text,
  p_product_id uuid,
  p_quantity integer,
  p_unit_price numeric,
  p_payment_method text,
  p_occurred_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_product public.products%ROWTYPE;
  v_client_name text;
  v_sale_id uuid;
  v_amount numeric(18,2);
  v_new_quantity integer;
  v_credit_id uuid;
  v_existing public.sales%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'active_user_required' USING ERRCODE = '42501';
  END IF;
  IF p_sale_id IS NULL OR p_product_id IS NULL OR p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'invalid_sale' USING ERRCODE = '22023';
  END IF;
  IF p_payment_method NOT IN ('cash', 'mobile_money', 'credit') THEN
    RAISE EXCEPTION 'invalid_payment_method' USING ERRCODE = '22023';
  END IF;

  -- Serialize retries for the same client-generated idempotency key, then recheck.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_sale_id::text, 0));
  SELECT s.* INTO v_existing FROM public.sales s WHERE s.id = p_sale_id;
  IF FOUND THEN
    IF v_existing.product_id IS DISTINCT FROM p_product_id
       OR v_existing.client_id IS DISTINCT FROM p_client_id
       OR v_existing.quantity IS DISTINCT FROM p_quantity
       OR v_existing.unit_price IS DISTINCT FROM p_unit_price
       OR v_existing.payment_method IS DISTINCT FROM p_payment_method
       OR (p_occurred_at IS NOT NULL AND v_existing.occurred_at IS DISTINCT FROM p_occurred_at)
       OR (p_client_id IS NULL AND v_existing.client_name IS DISTINCT FROM nullif(left(btrim(coalesce(p_client_name, '')), 160), '')) THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('ok', true, 'sale_id', v_existing.id, 'idempotent', true);
  END IF;

  SELECT * INTO v_product FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found' USING ERRCODE = 'P0002'; END IF;
  IF v_product.quantity < p_quantity THEN RAISE EXCEPTION 'insufficient_stock' USING ERRCODE = '23514'; END IF;
  IF p_unit_price IS NULL OR p_unit_price <= 0 OR p_unit_price IS DISTINCT FROM v_product.selling_price THEN
    RAISE EXCEPTION 'price_changed_refresh_catalog' USING ERRCODE = '23514';
  END IF;
  IF p_client_id IS NOT NULL THEN
    SELECT name INTO v_client_name FROM public.clients WHERE id = p_client_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'client_not_found' USING ERRCODE = 'P0002'; END IF;
  ELSE
    v_client_name := nullif(left(btrim(coalesce(p_client_name, '')), 160), '');
  END IF;

  v_amount := v_product.selling_price * p_quantity;
  v_new_quantity := v_product.quantity - p_quantity;
  UPDATE public.products SET quantity = v_new_quantity WHERE id = p_product_id;

  INSERT INTO public.sales (
    id, client_id, client_name, product_id, product_name, quantity,
    unit_price, amount, payment_method, occurred_at, created_by
  ) VALUES (
    p_sale_id, p_client_id, v_client_name, p_product_id, v_product.name, p_quantity,
    v_product.selling_price, v_amount, p_payment_method, coalesce(p_occurred_at, now()), auth.uid()
  );

  IF p_payment_method = 'credit' THEN
    INSERT INTO public.credits (sale_id, client_id, client_name, initial_amount, paid_amount)
    VALUES (p_sale_id, p_client_id, v_client_name, v_amount, 0)
    RETURNING id INTO v_credit_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'sale_id', p_sale_id, 'amount', v_amount,
    'stock_quantity', v_new_quantity, 'credit_id', v_credit_id, 'idempotent', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_sale(
  p_sale_id uuid,
  p_client_id uuid,
  p_client_name text,
  p_quantity integer,
  p_expected_updated_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_credit public.credits%ROWTYPE;
  v_client_name text;
  v_new_amount numeric(18,2);
  v_new_stock integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'active_user_required' USING ERRCODE = '42501';
  END IF;
  IF p_sale_id IS NULL OR p_quantity IS NULL OR p_quantity <= 0 OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'invalid_sale_update' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sale_not_found' USING ERRCODE = 'P0002'; END IF;
  IF p_client_id IS NOT NULL THEN
    SELECT name INTO v_client_name FROM public.clients WHERE id = p_client_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'client_not_found' USING ERRCODE = 'P0002'; END IF;
  ELSE
    v_client_name := nullif(left(btrim(coalesce(p_client_name, '')), 160), '');
  END IF;

  -- A retry after a lost response is a no-op if the requested final values already exist.
  IF v_sale.client_id IS NOT DISTINCT FROM p_client_id
     AND v_sale.quantity = p_quantity
     AND (p_client_id IS NOT NULL OR v_sale.client_name IS NOT DISTINCT FROM v_client_name) THEN
    RETURN jsonb_build_object('ok', true, 'sale_id', p_sale_id, 'idempotent', true,
      'amount', v_sale.amount, 'stock_quantity', (SELECT quantity FROM public.products WHERE id = v_sale.product_id));
  END IF;
  IF v_sale.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'sale_changed_refresh_before_edit' USING ERRCODE = '40001';
  END IF;

  SELECT * INTO v_product FROM public.products WHERE id = v_sale.product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found' USING ERRCODE = 'P0002'; END IF;
  v_new_amount := v_sale.unit_price * p_quantity;

  IF v_sale.payment_method = 'credit' THEN
    SELECT * INTO v_credit FROM public.credits WHERE sale_id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'credit_record_missing' USING ERRCODE = '23503'; END IF;
    IF v_credit.paid_amount > v_new_amount THEN
      RAISE EXCEPTION 'sale_amount_below_paid_credit' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF p_quantity > v_sale.quantity THEN
    IF v_product.quantity < (p_quantity - v_sale.quantity) THEN
      RAISE EXCEPTION 'insufficient_stock_for_sale_edit' USING ERRCODE = '23514';
    END IF;
    v_new_stock := v_product.quantity - (p_quantity - v_sale.quantity);
  ELSE
    v_new_stock := v_product.quantity + (v_sale.quantity - p_quantity);
  END IF;

  IF p_quantity IS DISTINCT FROM v_sale.quantity THEN
    UPDATE public.products SET quantity = v_new_stock WHERE id = v_sale.product_id;
  END IF;
  UPDATE public.sales SET
    client_id = p_client_id,
    client_name = v_client_name,
    quantity = p_quantity,
    amount = v_new_amount,
    updated_by = auth.uid()
  WHERE id = p_sale_id;

  IF v_sale.payment_method = 'credit' THEN
    UPDATE public.credits SET
      client_id = p_client_id,
      client_name = v_client_name,
      initial_amount = v_new_amount,
      updated_by = auth.uid()
    WHERE sale_id = p_sale_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'sale_id', p_sale_id, 'amount', v_new_amount,
    'stock_quantity', v_new_stock, 'idempotent', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_credit_payment(
  p_payment_id uuid,
  p_credit_id uuid,
  p_amount numeric,
  p_occurred_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_credit public.credits%ROWTYPE;
  v_payment_id uuid;
  v_new_paid numeric(18,2);
  v_existing public.credit_payments%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'active_user_required' USING ERRCODE = '42501';
  END IF;
  IF p_payment_id IS NULL OR p_credit_id IS NULL OR p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_payment' USING ERRCODE = '22023';
  END IF;
  -- Make retries safe even when simultaneous requests race after a timeout.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_payment_id::text, 0));
  SELECT * INTO v_existing FROM public.credit_payments WHERE id = p_payment_id;
  IF FOUND THEN
    IF v_existing.credit_id IS DISTINCT FROM p_credit_id
       OR v_existing.amount IS DISTINCT FROM p_amount
       OR (p_occurred_at IS NOT NULL AND v_existing.occurred_at IS DISTINCT FROM p_occurred_at) THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('ok', true, 'payment_id', v_existing.id, 'idempotent', true);
  END IF;

  SELECT * INTO v_credit FROM public.credits WHERE id = p_credit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'credit_not_found' USING ERRCODE = 'P0002'; END IF;
  IF p_amount > v_credit.remaining_amount THEN
    RAISE EXCEPTION 'payment_exceeds_remaining' USING ERRCODE = '23514';
  END IF;
  v_new_paid := v_credit.paid_amount + p_amount;
  INSERT INTO public.credit_payments (id, credit_id, amount, occurred_at, created_by)
  VALUES (p_payment_id, p_credit_id, p_amount, coalesce(p_occurred_at, now()), auth.uid());
  UPDATE public.credits SET paid_amount = v_new_paid WHERE id = p_credit_id;
  RETURN jsonb_build_object(
    'ok', true, 'payment_id', p_payment_id, 'credit_id', p_credit_id,
    'remaining_amount', v_credit.initial_amount - v_new_paid, 'idempotent', false
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_company_settings(p_company_name text, p_currency_label text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'admin_required' USING ERRCODE = '42501';
  END IF;
  IF p_company_name IS NULL OR char_length(btrim(p_company_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'invalid_company_name' USING ERRCODE = '22023';
  END IF;
  IF p_currency_label IS NULL OR char_length(btrim(p_currency_label)) NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'invalid_currency_label' USING ERRCODE = '22023';
  END IF;
  UPDATE public.company_settings
  SET company_name = btrim(p_company_name), currency_label = btrim(p_currency_label), updated_by = auth.uid()
  WHERE id = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.stamp_business_row() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.protect_business_identity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.touch_business_row() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_user(), public.is_admin() TO authenticated;
REVOKE ALL ON FUNCTION public.create_sale(uuid, uuid, text, uuid, integer, numeric, text, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_sale(uuid, uuid, text, integer, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_credit_payment(uuid, uuid, numeric, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_company_settings(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_sale(uuid, uuid, text, uuid, integer, numeric, text, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_sale(uuid, uuid, text, integer, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_credit_payment(uuid, uuid, numeric, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_company_settings(text, text) TO authenticated;

COMMIT;
