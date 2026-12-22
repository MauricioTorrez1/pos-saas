-- One row per sale line, net of its partial returns. The returned share of the subtotal is rounded half up in integers.
with returned as (
    select tenant_id, sale_line_id, cast(sum(quantity_milli) as bigint) as returned_milli
    from {{ core_table('sale_return_line') }}
    group by tenant_id, sale_line_id
)

select
    l.tenant_id,
    l.sale_line_id,
    l.sale_id,
    l.product_id,
    l.tenant_id || '|' || l.product_id as product_key,
    l.unit,
    l.quantity_milli,
    coalesce(r.returned_milli, 0) as returned_milli,
    l.quantity_milli - coalesce(r.returned_milli, 0) as net_quantity_milli,
    l.subtotal_cents,
    cast(
        l.subtotal_cents
        - (2 * cast(l.subtotal_cents as hugeint) * coalesce(r.returned_milli, 0) + l.quantity_milli) // (2 * l.quantity_milli)
        as bigint
    ) as net_revenue_cents
from {{ core_table('sale_line') }} as l
left join returned as r on r.tenant_id = l.tenant_id and r.sale_line_id = l.sale_line_id
