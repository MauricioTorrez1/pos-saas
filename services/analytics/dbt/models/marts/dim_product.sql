-- One row per product of each business, with its first and last day of net sales.
with sold as (
    select product_key, min(day) as first_sale_day, max(day) as last_sale_day
    from {{ ref('fct_product_daily_sales') }}
    group by product_key
)

select
    p.tenant_id,
    p.product_id,
    p.product_key,
    p.name,
    p.unit,
    p.status,
    p.is_active,
    p.created_day,
    s.first_sale_day,
    s.last_sale_day
from {{ ref('stg_products') }} as p
left join sold as s on s.product_key = p.product_key
