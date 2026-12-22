-- The catalog of each business. A product is never removed, only marked inactive or deleted.
select
    tenant_id,
    product_id,
    tenant_id || '|' || product_id as product_key,
    name,
    unit,
    status,
    status = 'active' as is_active,
    -- The cost the owner typed, in millionths of a peso (ADR 0121); null when none, never zero.
    unit_cost_e6,
    {{ local_day('created_at') }} as created_day
from {{ core_table('product') }}
