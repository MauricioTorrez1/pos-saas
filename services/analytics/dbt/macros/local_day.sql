{# The business's local day of a UTC moment, with the fixed offset of the register (ADR 0114). #}
{% macro local_day(moment) -%}
    cast({{ moment }} + to_hours({{ var('utc_offset_hours') }}) as date)
{%- endmacro %}
