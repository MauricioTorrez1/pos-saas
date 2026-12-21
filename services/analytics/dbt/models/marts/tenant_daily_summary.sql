-- One row per business and local day with sales: counts and net revenue before VAT, in integer cents.
with sales as (
    select tenant_id, sale_day as day, status
    from {{ ref('stg_sales') }}
),

counts as (
    select
        tenant_id,
        day,
        cast(count(*) filter (where status = 'completed') as bigint) as sales_count,
        cast(count(*) filter (where status = 'cancelled') as bigint) as cancelled_sales_count
    from sales
    group by tenant_id, day
),

revenue as (
    select tenant_id, day, cast(count(distinct product_id) as bigint) as products_sold, cast(sum(revenue_cents) as bigint) as revenue_cents
    from {{ ref('fct_product_daily_sales') }}
    group by tenant_id, day
)

select
    c.tenant_id,
    c.day,
    c.tenant_id || '|' || cast(c.day as varchar) as tenant_day_key,
    c.sales_count,
    c.cancelled_sales_count,
    coalesce(r.products_sold, 0) as products_sold,
    coalesce(r.revenue_cents, 0) as revenue_cents
from counts as c
left join revenue as r on r.tenant_id = c.tenant_id and r.day = c.day
