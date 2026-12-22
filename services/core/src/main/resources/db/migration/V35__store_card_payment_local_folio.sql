-- The folio the register gives each card payment (E1-83, ADR 0126): four letters of the business, two of the register
-- and a counter of seven digits, such as TLAPC10000001. The cashier types it in the terminal or matches it with the
-- voucher. Registers before 0.2.39 do not send it, so it is null for their payments and for every other method.
ALTER TABLE sale_payment
    ADD COLUMN local_folio text CHECK (local_folio IS NULL OR local_folio ~ '^[A-Z0-9]{6}[0-9]{7}$');
