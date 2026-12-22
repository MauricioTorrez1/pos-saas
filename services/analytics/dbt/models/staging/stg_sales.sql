-- One row per charged sale with the day it counts on and whether a return gave it back whole (ADRs 0100 and 0107).
with refunded as (
    select tenant_id, sale_id, cast(sum(total_cents) as bigint) as refunded_cents
    from {{ core_table('sale_return') }}
    group by tenant_id, sale_id
),

latest_move as (
    select tenant_id, sale_id, to_date
    from {{ core_table('sale_day_move') }}
    qualify row_number() over (partition by tenant_id, sale_id order by occurred_at desc, move_id desc) = 1
)

select
    s.tenant_id,
    s.sale_id,
    s.completed_at,
    -- The latest move to another day wins, else the day it was captured for, else the local day it was charged.
    coalesce(m.to_date, s.business_date, {{ local_day('s.completed_at') }}) as sale_day,
    s.subtotal_cents,
    s.total_cents,
    coalesce(r.refunded_cents, 0) as refunded_cents,
    case when coalesce(r.refunded_cents, 0) >= s.total_cents then 'cancelled' else 'completed' end as status
from {{ core_table('sale') }} as s
left join refunded as r on r.tenant_id = s.tenant_id and r.sale_id = s.sale_id
left join latest_move as m on m.tenant_id = s.tenant_id and m.sale_id = s.sale_id
