-- Net sales per business, product and local day: what the forecast and the assortment analysis read (F5-02).
-- Only charged sales count; a sale given back whole never does, and a day whose returns cancel it disappears.
select
    l.tenant_id,
    l.product_id,
    l.product_key,
    l.unit,
    s.sale_day as day,
    l.tenant_id || '|' || l.product_id || '|' || l.unit || '|' || cast(s.sale_day as varchar) as product_day_key,
    cast(count(distinct s.sale_id) as bigint) as sales_count,
    cast(sum(l.net_quantity_milli) as bigint) as quantity_milli,
    cast(sum(l.net_revenue_cents) as bigint) as revenue_cents
from {{ ref('stg_sale_lines') }} as l
inner join {{ ref('stg_sales') }} as s on s.tenant_id = l.tenant_id and s.sale_id = l.sale_id
where s.status = 'completed'
group by l.tenant_id, l.product_id, l.product_key, l.unit, s.sale_day
having sum(l.net_quantity_milli) > 0
