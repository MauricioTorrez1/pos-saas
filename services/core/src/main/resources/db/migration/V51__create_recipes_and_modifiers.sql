-- F4-13, F4-14: recipes, ingredients and modifiers, opt-in per product (ADR 0152).
--
-- A product sold by the piece may have a recipe (what one unit takes out of each ingredient) and groups of modifiers
-- that the customer chooses from, each option with its price per unit in cents and ingredients of its own. A product
-- with neither sells exactly as before. An ingredient may be a product that is never rung up (sellable false).
--
-- The configuration tables are replaced whole each time the owner saves the product: they are not a ledger. What a
-- sale took is copied onto the sale (names, prices and quantities), so editing a recipe never changes a past sale. Like
-- sale_line, the sale tables do not reference product.
--
-- The inventory stays the immutable ledger: the core derives what a sale took from sale_line, and now also from
-- sale_line_ingredient; a line made to order (a product with a recipe) does not take its own product.

ALTER TABLE product
    ADD COLUMN sellable boolean NOT NULL DEFAULT true;

-- What one unit of a product takes out of an ingredient, in thousandths of the ingredient's unit.
CREATE TABLE product_recipe_item
(
    tenant_id      uuid   NOT NULL DEFAULT current_tenant_id(),
    product_id     uuid   NOT NULL,
    ingredient_id  uuid   NOT NULL,
    position       int    NOT NULL CHECK (position BETWEEN 1 AND 30),
    quantity_milli bigint NOT NULL CHECK (quantity_milli BETWEEN 1 AND 1000000),
    PRIMARY KEY (tenant_id, product_id, ingredient_id),
    CONSTRAINT product_recipe_item_not_itself CHECK (product_id <> ingredient_id),
    CONSTRAINT product_recipe_item_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
    CONSTRAINT product_recipe_item_ingredient_fk FOREIGN KEY (tenant_id, ingredient_id) REFERENCES product (tenant_id, id)
);

CREATE INDEX product_recipe_item_ingredient_idx ON product_recipe_item (tenant_id, ingredient_id);

-- A group of options the customer chooses from, such as the toppings of a waffle.
CREATE TABLE product_modifier_group
(
    tenant_id      uuid NOT NULL DEFAULT current_tenant_id(),
    id             uuid NOT NULL,
    product_id     uuid NOT NULL,
    position       int  NOT NULL CHECK (position BETWEEN 1 AND 10),
    name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    min_selections int  NOT NULL CHECK (min_selections BETWEEN 0 AND 30),
    max_selections int  NOT NULL CHECK (max_selections BETWEEN 1 AND 30),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT product_modifier_group_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT product_modifier_group_range CHECK (min_selections <= max_selections),
    CONSTRAINT product_modifier_group_position_unique UNIQUE (tenant_id, product_id, position),
    CONSTRAINT product_modifier_group_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

CREATE TABLE product_modifier_option
(
    tenant_id   uuid   NOT NULL DEFAULT current_tenant_id(),
    id          uuid   NOT NULL,
    group_id    uuid   NOT NULL,
    position    int    NOT NULL CHECK (position BETWEEN 1 AND 30),
    name        text   NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    -- Per unit of the product, VAT included like the price of the product.
    price_cents bigint NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT product_modifier_option_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT product_modifier_option_position_unique UNIQUE (tenant_id, group_id, position),
    CONSTRAINT product_modifier_option_group_fk FOREIGN KEY (tenant_id, group_id) REFERENCES product_modifier_group (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE product_modifier_option_ingredient
(
    tenant_id      uuid   NOT NULL DEFAULT current_tenant_id(),
    option_id      uuid   NOT NULL,
    ingredient_id  uuid   NOT NULL,
    position       int    NOT NULL CHECK (position BETWEEN 1 AND 30),
    quantity_milli bigint NOT NULL CHECK (quantity_milli BETWEEN 1 AND 1000000),
    PRIMARY KEY (tenant_id, option_id, ingredient_id),
    CONSTRAINT product_modifier_option_ingredient_option_fk FOREIGN KEY (tenant_id, option_id) REFERENCES product_modifier_option (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT product_modifier_option_ingredient_fk FOREIGN KEY (tenant_id, ingredient_id) REFERENCES product (tenant_id, id)
);

CREATE INDEX product_modifier_option_ingredient_idx ON product_modifier_option_ingredient (tenant_id, ingredient_id);

-- A line of a product with a recipe is made at the moment: its own stock does not move, its ingredients do.
ALTER TABLE sale_line
    ADD COLUMN made_to_order boolean NOT NULL DEFAULT false;

-- The options a line was sold with, per unit, as the ticket printed them.
CREATE TABLE sale_line_modifier
(
    tenant_id    uuid   NOT NULL DEFAULT current_tenant_id(),
    sale_line_id uuid   NOT NULL,
    position     int    NOT NULL CHECK (position BETWEEN 1 AND 60),
    sale_id      uuid   NOT NULL,
    option_id    uuid   NOT NULL,
    group_name   text   NOT NULL,
    option_name  text   NOT NULL,
    price_cents  bigint NOT NULL CHECK (price_cents >= 0),
    PRIMARY KEY (tenant_id, sale_line_id, position),
    CONSTRAINT sale_line_modifier_line_fk FOREIGN KEY (tenant_id, sale_line_id) REFERENCES sale_line (tenant_id, id)
);

CREATE INDEX sale_line_modifier_sale_idx ON sale_line_modifier (tenant_id, sale_id);

-- What a whole line took out of each ingredient: its recipe and its options, added by ingredient.
CREATE TABLE sale_line_ingredient
(
    tenant_id      uuid   NOT NULL DEFAULT current_tenant_id(),
    id             uuid   NOT NULL DEFAULT uuid_v7(),
    sale_line_id   uuid   NOT NULL,
    sale_id        uuid   NOT NULL,
    product_id     uuid   NOT NULL,
    unit           text   NOT NULL CHECK (unit IN ('piece', 'meter', 'kilogram', 'liter')),
    quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT sale_line_ingredient_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT sale_line_ingredient_once UNIQUE (tenant_id, sale_line_id, product_id),
    CONSTRAINT sale_line_ingredient_line_fk FOREIGN KEY (tenant_id, sale_line_id) REFERENCES sale_line (tenant_id, id)
);

CREATE INDEX sale_line_ingredient_product_idx ON sale_line_ingredient (tenant_id, product_id);

-- What a returned line put back into each ingredient, in proportion to the units returned.
CREATE TABLE sale_return_line_ingredient
(
    tenant_id      uuid   NOT NULL DEFAULT current_tenant_id(),
    id             uuid   NOT NULL DEFAULT uuid_v7(),
    return_line_id uuid   NOT NULL,
    return_id      uuid   NOT NULL,
    sale_line_id   uuid   NOT NULL,
    product_id     uuid   NOT NULL,
    quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
    PRIMARY KEY (tenant_id, id),
    CONSTRAINT sale_return_line_ingredient_id_is_uuid_v7 CHECK (is_uuid_v7(id)),
    CONSTRAINT sale_return_line_ingredient_once UNIQUE (tenant_id, return_line_id, product_id),
    CONSTRAINT sale_return_line_ingredient_line_fk FOREIGN KEY (tenant_id, return_line_id) REFERENCES sale_return_line (tenant_id, id)
);

CREATE INDEX sale_return_line_ingredient_sold_idx ON sale_return_line_ingredient (tenant_id, sale_line_id, product_id);

-- Row-level security on all of them; the records of a sale are also append-only, as the other ledgers (V5, V44, V47).
DO
$$
    DECLARE
        business_table text;
    BEGIN
        FOREACH business_table IN ARRAY ARRAY ['product_recipe_item', 'product_modifier_group', 'product_modifier_option',
            'product_modifier_option_ingredient', 'sale_line_modifier', 'sale_line_ingredient', 'sale_return_line_ingredient']
            LOOP
                EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', business_table);
                EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', business_table);
                EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())',
                               business_table || '_isolation', business_table);
            END LOOP;
        FOREACH business_table IN ARRAY ARRAY ['sale_line_modifier', 'sale_line_ingredient', 'sale_return_line_ingredient']
            LOOP
                EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_modification()',
                               business_table || '_append_only', business_table);
                EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON %I FROM pos_app', business_table);
            END LOOP;
    END
$$;
