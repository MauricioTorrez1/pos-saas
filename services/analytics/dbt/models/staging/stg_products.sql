-- The catalog of each business. A product is never removed, only marked inactive or deleted.
select
    tenant_id,
    product_id,
    tenant_id || '|' || product_id as product_key,
    name,
    unit,
    status,
    status = 'active' as is_active,
    {{ local_day('created_at') }} as created_day
from {{ ref('core_product') }}
