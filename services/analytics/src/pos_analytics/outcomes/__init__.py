"""What each suggestion expected against what actually happened, per business (F5-09, ADR 0143).

- `forecasts`: every published forecast version, scored on the weeks that have closed since, beside a naive forecast.
- `combos`: the pairs suggested on a day, and whether their lift held in the weeks that followed.
- `promotions`: the effect of each promotion rule on the sales and margin of its products, against the period before.
"""
