{#
  One table of the core (ADR 0123). With the default `core_data: seeds` it is the synthetic seed `core_<name>`; with
  `core_data: extracted` it is the table `core_raw.<name>` that `pos-analytics extract` loaded from the core through
  the read-only role `pos_analytics`. The models are the same either way.
#}
{% macro core_table(name) -%}
    {%- if var('core_data', 'seeds') == 'extracted' -%}
        {{ source('core', name) }}
    {%- else -%}
        {{ ref('core_' ~ name) }}
    {%- endif -%}
{%- endmacro %}
