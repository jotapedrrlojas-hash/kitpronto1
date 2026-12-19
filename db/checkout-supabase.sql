-- Loja — preparação do banco para o checkout Pix.
-- Rodar no SQL Editor do Supabase. Pode ser executado mais de uma vez.
-- Junta as migrações 004 (catálogo do checkout), 006 (montagem do pedido) e 013 (dados do Pix).
-- Requer as migrações 001 a 003 (já usadas pela vitrine).

BEGIN;

-- Only published, active SKUs; never customer information or write access.
CREATE OR REPLACE VIEW sports.checkout_catalog WITH (security_barrier = true) AS
SELECT v.sku, v.id AS variant_id, p.slug, p.name AS product_name,
       v.size_label, v.color_label,
       coalesce(v.sale_price_cents, v.price_cents) AS unit_price_cents,
       v.unlimited_stock,
       CASE WHEN v.unlimited_stock THEN NULL
            ELSE coalesce(i.on_hand - i.reserved, 0)
       END AS available_quantity
FROM sports.variants AS v
JOIN sports.products AS p ON p.id = v.product_id
LEFT JOIN sports.inventory AS i ON i.variant_id = v.id
WHERE v.active AND p.published_at IS NOT NULL AND p.published_at <= now();

REVOKE ALL ON sports.checkout_catalog FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sports_panel_local') THEN
    GRANT USAGE ON SCHEMA sports TO sports_panel_local;
    GRANT SELECT ON sports.checkout_catalog TO sports_panel_local;
  END IF;
END $$;

COMMIT;

BEGIN;

-- Internal idempotency scope is allocated by trusted server code, not the browser.
CREATE TABLE IF NOT EXISTS sports.order_assembly_requests (
  checkout_scope uuid NOT NULL,
  request_key uuid NOT NULL,
  request_spec jsonb NOT NULL,
  order_id uuid UNIQUE REFERENCES sports.orders,
  reservation_expires_at timestamptz,
  PRIMARY KEY (checkout_scope, request_key),
  CHECK ((order_id IS NULL) = (reservation_expires_at IS NULL))
);
REVOKE ALL ON sports.order_assembly_requests FROM PUBLIC;

-- Privileged server-only function. No role receives EXECUTE automatically.
-- p_items and p_shipping are a previously accepted, authenticated server quote,
-- not client-supplied price or shipping fields. No payment is created here.
CREATE OR REPLACE FUNCTION sports.assemble_pending_order(
  p_scope uuid, p_key uuid, p_items jsonb, p_shipping jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $assembly$
DECLARE
  wanted integer;
  resolved integer := 0;
  total_units integer;
  subtotal bigint := 0;
  shipping_cents integer;
  shipping_expires timestamptz;
  expires_at timestamptz;
  specification jsonb;
  previous sports.order_assembly_requests%ROWTYPE;
  entry record;
  snapshots jsonb := '[]'::jsonb;
  created_order uuid;
  order_record sports.orders%ROWTYPE;
BEGIN
  IF p_scope IS NULL OR p_key IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_shipping) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='P0101', MESSAGE='Cotação inválida.';
  END IF;
  wanted := jsonb_array_length(p_items);
  IF wanted NOT BETWEEN 1 AND 25 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) AS data(item)
    WHERE jsonb_typeof(item) IS DISTINCT FROM 'object'
       OR jsonb_typeof(item->'sku') IS DISTINCT FROM 'string'
       OR jsonb_typeof(item->'quantity') IS DISTINCT FROM 'number'
       OR jsonb_typeof(item->'unit_price_cents') IS DISTINCT FROM 'number'
       OR (item->>'sku') !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
       OR (item->>'quantity') !~ '^[1-9][0-9]?$'
       OR (item->>'unit_price_cents') !~ '^[1-9][0-9]{0,9}$'
  ) OR jsonb_typeof(p_shipping->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_shipping->'cost_cents') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_shipping->'expires_at') IS DISTINCT FROM 'string'
    OR (p_shipping->>'id') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    OR (p_shipping->>'cost_cents') !~ '^(0|[1-9][0-9]{0,9})$'
    OR (p_shipping->>'expires_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$' THEN
    RAISE EXCEPTION USING ERRCODE='P0101', MESSAGE='Cotação inválida.';
  END IF;
  IF ((p_shipping->>'cost_cents')::bigint > 2147483647) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) AS data(item)
    WHERE (item->>'unit_price_cents')::bigint > 2147483647
  ) THEN
    RAISE EXCEPTION USING ERRCODE='P0101', MESSAGE='Cotação inválida.';
  END IF;
  shipping_cents := (p_shipping->>'cost_cents')::integer;
  BEGIN
    shipping_expires := (p_shipping->>'expires_at')::timestamptz;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
    RAISE EXCEPTION USING ERRCODE='P0101', MESSAGE='Cotação inválida.';
  END;
  SELECT sum((item->>'quantity')::integer)::integer,
      jsonb_build_object('shipping_id',p_shipping->>'id','shipping_cents',shipping_cents,
       'shipping_expiry_epoch',extract(epoch FROM shipping_expires),
       'items',jsonb_agg(jsonb_build_object('sku',item->>'sku','quantity',(item->>'quantity')::integer,
                        'unit_price_cents',(item->>'unit_price_cents')::integer) ORDER BY (item->>'sku') COLLATE "C"))
    INTO total_units, specification FROM jsonb_array_elements(p_items) AS data(item);
  IF total_units > 99 OR wanted <> (
    SELECT count(DISTINCT item->>'sku') FROM jsonb_array_elements(p_items) AS data(item)
  ) THEN
    RAISE EXCEPTION USING ERRCODE='P0101', MESSAGE='Cotação inválida.';
  END IF;

  INSERT INTO sports.order_assembly_requests (checkout_scope, request_key, request_spec)
    VALUES (p_scope,p_key,specification) ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT previous FROM sports.order_assembly_requests AS a
    WHERE a.checkout_scope=p_scope AND a.request_key=p_key FOR UPDATE;
  IF previous.request_spec IS DISTINCT FROM specification THEN
    RAISE EXCEPTION USING ERRCODE='P0102', MESSAGE='A chave da tentativa já foi usada.';
  END IF;
  IF previous.order_id IS NOT NULL THEN
    created_order := previous.order_id;
    expires_at := previous.reservation_expires_at;
  ELSE
    IF shipping_expires <= clock_timestamp() OR shipping_expires > clock_timestamp() + interval '30 minutes' THEN
      RAISE EXCEPTION USING ERRCODE='P0103', MESSAGE='Cotação de frete vencida ou indisponível.';
    END IF;
    FOR entry IN (
      SELECT v.id AS variant_id, v.sku, p.name AS product_name, v.size_label, v.color_label,
             coalesce(v.sale_price_cents,v.price_cents) AS price_cents, v.unlimited_stock,
             q.quantity, q.unit_price_cents AS quoted_price
      FROM jsonb_to_recordset(specification->'items') AS q(sku text, quantity integer, unit_price_cents integer)
      JOIN sports.variants AS v ON v.sku = q.sku
      JOIN sports.products AS p ON p.id = v.product_id
      WHERE v.active AND p.published_at IS NOT NULL AND p.published_at <= statement_timestamp()
      ORDER BY v.id FOR SHARE OF v,p
    ) LOOP
      resolved := resolved + 1;
      IF entry.price_cents <> entry.quoted_price THEN
        RAISE EXCEPTION USING ERRCODE='P0104', MESSAGE='O preço mudou; recalcule a cotação.';
      END IF;
      subtotal := subtotal + entry.price_cents::bigint * entry.quantity;
      IF subtotal + shipping_cents > 2147483647 THEN
        RAISE EXCEPTION USING ERRCODE='P0101', MESSAGE='Cotação inválida.';
      END IF;
      IF NOT entry.unlimited_stock THEN
        UPDATE sports.inventory AS i SET reserved=i.reserved + entry.quantity
        WHERE i.variant_id=entry.variant_id AND i.on_hand - i.reserved >= entry.quantity;
        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE='P0105', MESSAGE='Quantidade não disponível.';
        END IF;
      END IF;
      snapshots := snapshots || jsonb_build_array(to_jsonb(entry));
    END LOOP;
    IF resolved <> wanted THEN
      RAISE EXCEPTION USING ERRCODE='P0105', MESSAGE='Quantidade não disponível.';
    END IF;
    IF shipping_expires <= clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='P0103', MESSAGE='Cotação de frete vencida ou indisponível.';
    END IF;
    expires_at := clock_timestamp() + interval '15 minutes';
    INSERT INTO sports.orders (status, subtotal_cents, shipping_cents)
      VALUES ('awaiting_payment',subtotal::integer,shipping_cents) RETURNING id INTO created_order;
    INSERT INTO sports.order_items (order_id,variant_id,sku_snapshot,product_snapshot,size_snapshot,color_snapshot,quantity,unit_price_cents)
    SELECT created_order, x.variant_id,x.sku,x.product_name,x.size_label,x.color_label,x.quantity,x.price_cents
      FROM jsonb_to_recordset(snapshots) AS x(
        variant_id uuid,sku text,product_name text,size_label text,color_label text,quantity integer,price_cents integer);
    INSERT INTO sports.stock_reservations (order_id,variant_id,quantity,expires_at)
    SELECT created_order,x.variant_id,x.quantity,expires_at
      FROM jsonb_to_recordset(snapshots) AS x(variant_id uuid,quantity integer,unlimited_stock boolean)
      WHERE NOT x.unlimited_stock;
    INSERT INTO sports.order_history (order_id,status) VALUES (created_order,'awaiting_payment');
    UPDATE sports.order_assembly_requests AS a
      SET order_id=created_order,reservation_expires_at=expires_at
      WHERE a.checkout_scope=p_scope AND a.request_key=p_key;
  END IF;

  SELECT * INTO STRICT order_record FROM sports.orders AS o WHERE o.id=created_order;
  RETURN jsonb_build_object('order_id',created_order,'order_number',order_record.order_number::text,
     'status',order_record.status,'subtotal_cents',order_record.subtotal_cents,'shipping_cents',order_record.shipping_cents,
     'total_cents',order_record.total_cents,'reservation_expires_at',expires_at,
     'reused',previous.order_id IS NOT NULL,
     'items',(SELECT jsonb_agg(jsonb_build_object('sku',oi.sku_snapshot,'quantity',oi.quantity,
       'unit_price_cents',oi.unit_price_cents,'product_name',oi.product_snapshot,'size',oi.size_snapshot,'color',oi.color_snapshot)
       ORDER BY oi.sku_snapshot COLLATE "C") FROM sports.order_items AS oi WHERE oi.order_id=created_order));
END;
$assembly$;
REVOKE ALL ON FUNCTION sports.assemble_pending_order(uuid,uuid,jsonb,jsonb) FROM PUBLIC;

-- Locks the same order future payment writers must lock. An active, paid or
-- refunded attempt blocks release; a separately verified terminal attempt does not.
CREATE OR REPLACE FUNCTION sports.expire_unpaid_assembled_order(p_order uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $expiry$
DECLARE
  entry record;
  observed timestamptz;
BEGIN
  SELECT a.reservation_expires_at INTO observed
  FROM sports.orders AS o JOIN sports.order_assembly_requests AS a ON a.order_id=o.id
  WHERE o.id=p_order AND o.status='awaiting_payment' FOR UPDATE OF o;
  IF NOT FOUND OR observed > clock_timestamp() OR EXISTS (
    SELECT 1 FROM sports.payments AS p WHERE p.order_id=p_order AND p.status IN ('pending','paid','refunded')
  ) THEN RETURN false; END IF;
  FOR entry IN (
    SELECT r.* FROM sports.stock_reservations AS r
    WHERE r.order_id=p_order AND r.state='active' ORDER BY r.variant_id FOR UPDATE
  ) LOOP
    UPDATE sports.inventory AS i SET reserved=i.reserved-entry.quantity
      WHERE i.variant_id=entry.variant_id AND i.reserved >= entry.quantity;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='P0106', MESSAGE='Reserva inconsistente.';
    END IF;
    UPDATE sports.stock_reservations AS r SET state='released'
      WHERE r.order_id=p_order AND r.variant_id=entry.variant_id;
  END LOOP;
  UPDATE sports.orders SET status='cancelled' WHERE id=p_order;
  INSERT INTO sports.order_history (order_id,status) VALUES (p_order,'cancelled');
  RETURN true;
END;
$expiry$;
REVOKE ALL ON FUNCTION sports.expire_unpaid_assembled_order(uuid) FROM PUBLIC;

COMMIT;

BEGIN;

-- Dados da cobrança Pix exibidos ao comprador (código copia e cola e QR Code).
-- Não são segredos: valem só para pagar este pedido, e só o navegador que criou o pedido os vê.
ALTER TABLE sports.payments ADD COLUMN IF NOT EXISTS pix_code text CHECK (length(pix_code) <= 1000);
ALTER TABLE sports.payments ADD COLUMN IF NOT EXISTS pix_qr_data_uri text CHECK (length(pix_qr_data_uri) <= 200000);
CREATE INDEX IF NOT EXISTS payments_order_created ON sports.payments(order_id, created_at DESC);

COMMIT;

-- Conferência: as três colunas devem vir "true".
SELECT to_regclass('sports.checkout_catalog') IS NOT NULL AS catalogo_checkout,
       to_regprocedure('sports.assemble_pending_order(uuid,uuid,jsonb,jsonb)') IS NOT NULL AS montagem_pedido,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='sports' AND table_name='payments' AND column_name='pix_code') AS dados_pix;
