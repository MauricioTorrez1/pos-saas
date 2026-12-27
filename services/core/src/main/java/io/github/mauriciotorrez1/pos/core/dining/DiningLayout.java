package io.github.mauriciotorrez1.pos.core.dining;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/**
 * The map of tables of each branch and the kitchen stations, as the owner draws them in the panel (F4-19, ADR 0157). A
 * table or a station is turned off, never deleted, because past sales and tickets name it. The registers read the
 * result through {@link BusinessSetup}.
 */
@Service
public class DiningLayout {

    /** Columns of the grid of the map, counted from 0. */
    public static final int GRID_COLUMNS = 12;
    /** Rows of the grid of the map, counted from 0. */
    public static final int GRID_ROWS = 8;
    /** The most active tables a branch may have. */
    public static final int MAX_TABLES = 200;
    /** The most active stations a business may have. */
    public static final int MAX_STATIONS = 20;
    private static final int MAX_NAME = 40;
    private static final int MAX_SEATS = 30;
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;

    DiningLayout(JdbcTemplate jdbc, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    /**
     * A table of the map.
     *
     * @param id       UUIDv7
     * @param branchId its branch
     * @param name     such as «Mesa 4»
     * @param area     such as «Terraza», or null
     * @param seats    1 to 30
     * @param x        its column, 0 to 11
     * @param y        its row, 0 to 7
     * @param active   false once the owner turned it off
     */
    public record TableView(UUID id, UUID branchId, String name, String area, int seats, int x, int y, boolean active) {
    }

    /**
     * What the owner sends to create or change a table.
     *
     * @param branchId its branch; ignored by a change
     * @param name     1 to 40 characters
     * @param area     up to 40 characters, or blank for none
     * @param seats    1 to 30
     * @param x        0 to 11
     * @param y        0 to 7
     * @param active   null keeps it as it is; a new table is active
     */
    public record TableDraft(UUID branchId, String name, String area, Integer seats, Integer x, Integer y, Boolean active) {
    }

    /**
     * A kitchen station with the products it prepares.
     *
     * @param id         UUIDv7
     * @param name       such as «Cocina»
     * @param position   its order; the first takes the products that are in no station
     * @param active     false once the owner turned it off
     * @param productIds the products it prepares
     */
    public record StationView(UUID id, String name, int position, boolean active, List<UUID> productIds) {
    }

    /**
     * Lists the tables of a branch, active first, by row and column.
     *
     * @param branchId the branch
     * @return its tables
     */
    @Transactional(readOnly = true)
    public List<TableView> tables(UUID branchId) {
        return jdbc.query("""
                SELECT id, branch_id, name, area, seats, grid_x, grid_y, active FROM dining_table
                WHERE branch_id = ? ORDER BY active DESC, grid_y, grid_x, name
                """, (rs, row) -> new TableView(rs.getObject("id", UUID.class), rs.getObject("branch_id", UUID.class),
                rs.getString("name"), rs.getString("area"), rs.getInt("seats"), rs.getInt("grid_x"), rs.getInt("grid_y"),
                rs.getBoolean("active")), branchId);
    }

    /**
     * Adds a table to the map of a branch.
     *
     * @param actorId who adds it
     * @param draft   the table
     * @return the new table
     * @throws InvalidDiningException       if a field is not valid, or its name or cell is taken in its branch
     * @throws UnknownDiningEntityException if the business has no such branch
     */
    @Transactional
    public TableView createTable(UUID actorId, TableDraft draft) {
        if (draft == null || draft.branchId() == null) {
            throw new InvalidDiningException("branchId is required");
        }
        if (jdbc.queryForList("SELECT 1 FROM branch WHERE id = ?", Integer.class, draft.branchId()).isEmpty()) {
            throw new UnknownDiningEntityException("branch", draft.branchId());
        }
        Integer count = jdbc.queryForObject("SELECT count(*) FROM dining_table WHERE branch_id = ? AND active", Integer.class, draft.branchId());
        if (count != null && count >= MAX_TABLES) {
            throw new InvalidDiningException("a branch has at most " + MAX_TABLES + " active tables");
        }
        TableView table = new TableView(Uuid7.next(), draft.branchId(), requireName(draft.name(), "name"), optionalName(draft.area()),
                requireRange(draft.seats(), 1, MAX_SEATS, "seats"), requireRange(draft.x(), 0, GRID_COLUMNS - 1, "x"),
                requireRange(draft.y(), 0, GRID_ROWS - 1, "y"), true);
        saveTable(() -> jdbc.update("""
                INSERT INTO dining_table (id, branch_id, name, area, seats, grid_x, grid_y) VALUES (?, ?, ?, ?, ?, ?, ?)
                """, table.id(), table.branchId(), table.name(), table.area(), table.seats(), table.x(), table.y()));
        auditLog.record(new AuditEntry(actorId, "dining_table.created", "dining_table", table.id(), null, JSON.valueToTree(table).toString()));
        return table;
    }

    /**
     * Changes a table: its name, area, seats, place, or turns it off or on again.
     *
     * @param actorId who changes it
     * @param id      the table
     * @param draft   the fields to change; a null one stays
     * @return the table as it is now
     * @throws InvalidDiningException       if a field is not valid, or its name or cell is taken in its branch
     * @throws UnknownDiningEntityException if the business has no such table
     */
    @Transactional
    public TableView updateTable(UUID actorId, UUID id, TableDraft draft) {
        TableView before = findTable(id);
        if (draft == null) {
            throw new InvalidDiningException("the body must hold the fields to change");
        }
        TableView after = new TableView(id, before.branchId(),
                draft.name() == null ? before.name() : requireName(draft.name(), "name"),
                draft.area() == null ? before.area() : optionalName(draft.area()),
                draft.seats() == null ? before.seats() : requireRange(draft.seats(), 1, MAX_SEATS, "seats"),
                draft.x() == null ? before.x() : requireRange(draft.x(), 0, GRID_COLUMNS - 1, "x"),
                draft.y() == null ? before.y() : requireRange(draft.y(), 0, GRID_ROWS - 1, "y"),
                draft.active() == null ? before.active() : draft.active());
        saveTable(() -> jdbc.update("""
                UPDATE dining_table SET name = ?, area = ?, seats = ?, grid_x = ?, grid_y = ?, active = ?, updated_at = now() WHERE id = ?
                """, after.name(), after.area(), after.seats(), after.x(), after.y(), after.active(), id));
        auditLog.record(new AuditEntry(actorId, "dining_table.updated", "dining_table", id,
                JSON.valueToTree(before).toString(), JSON.valueToTree(after).toString()));
        return after;
    }

    /**
     * Lists the kitchen stations, active first, by position, with their products.
     *
     * @return the stations
     */
    @Transactional(readOnly = true)
    public List<StationView> stations() {
        Map<UUID, List<UUID>> products = new LinkedHashMap<>();
        jdbc.query("SELECT station_id, product_id FROM kitchen_station_product ORDER BY product_id", rs -> {
            products.computeIfAbsent(rs.getObject("station_id", UUID.class), key -> new ArrayList<>()).add(rs.getObject("product_id", UUID.class));
        });
        return jdbc.query("SELECT id, name, position, active FROM kitchen_station ORDER BY active DESC, position, name", (rs, row) -> {
            UUID id = rs.getObject("id", UUID.class);
            return new StationView(id, rs.getString("name"), rs.getInt("position"), rs.getBoolean("active"),
                    List.copyOf(products.getOrDefault(id, List.of())));
        });
    }

    /**
     * Adds a kitchen station after the others.
     *
     * @param actorId who adds it
     * @param name    1 to 40 characters, not the name of another active station
     * @return the new station, without products
     * @throws InvalidDiningException if the name is not valid or taken, or the business has 20 stations
     */
    @Transactional
    public StationView createStation(UUID actorId, String name) {
        String cleanName = requireName(name, "name");
        Integer active = jdbc.queryForObject("SELECT count(*) FROM kitchen_station WHERE active", Integer.class);
        if (active != null && active >= MAX_STATIONS) {
            throw new InvalidDiningException("a business has at most " + MAX_STATIONS + " active stations");
        }
        Integer position = jdbc.queryForObject("SELECT least(coalesce(max(position), 0) + 1, ?) FROM kitchen_station", Integer.class, MAX_STATIONS);
        UUID id = Uuid7.next();
        saveStation(() -> jdbc.update("INSERT INTO kitchen_station (id, name, position) VALUES (?, ?, ?)", id, cleanName, position));
        auditLog.record(new AuditEntry(actorId, "kitchen_station.created", "kitchen_station", id, null, JSON.createObjectNode().put("name", cleanName).toString()));
        return find(id);
    }

    /**
     * Renames a station, turns it off or on, and sets the products it prepares. A product taken from another station
     * moves here. A station turned off keeps no products: they go back to the first station.
     *
     * @param actorId    who changes it
     * @param id         the station
     * @param name       its new name, or null to keep it
     * @param active     whether it is on, or null to keep it
     * @param productIds the products it prepares, or null to keep them
     * @return the station as it is now
     * @throws InvalidDiningException       if the name is not valid or taken, or a product is not of the business
     * @throws UnknownDiningEntityException if the business has no such station
     */
    @Transactional
    public StationView updateStation(UUID actorId, UUID id, String name, Boolean active, List<UUID> productIds) {
        StationView before = find(id);
        String cleanName = name == null ? before.name() : requireName(name, "name");
        boolean isActive = active == null ? before.active() : active;
        saveStation(() -> jdbc.update("UPDATE kitchen_station SET name = ?, active = ? WHERE id = ?", cleanName, isActive, id));
        if (!isActive) {
            jdbc.update("DELETE FROM kitchen_station_product WHERE station_id = ?", id);
        } else if (productIds != null) {
            setProducts(id, productIds);
        }
        StationView after = find(id);
        auditLog.record(new AuditEntry(actorId, "kitchen_station.updated", "kitchen_station", id,
                JSON.valueToTree(before).toString(), JSON.valueToTree(after).toString()));
        return after;
    }

    private void setProducts(UUID stationId, List<UUID> productIds) {
        LinkedHashSet<UUID> unique = new LinkedHashSet<>(productIds);
        if (unique.contains(null) || unique.size() > 5000) {
            throw new InvalidDiningException("productIds must be at most 5000 products");
        }
        jdbc.update("DELETE FROM kitchen_station_product WHERE station_id = ?", stationId);
        for (UUID productId : unique) {
            if (jdbc.queryForList("SELECT 1 FROM product WHERE id = ? AND deleted_at IS NULL", Integer.class, productId).isEmpty()) {
                throw new InvalidDiningException("product " + productId + " is not a product of the business");
            }
            jdbc.update("""
                    INSERT INTO kitchen_station_product (product_id, station_id) VALUES (?, ?)
                    ON CONFLICT (tenant_id, product_id) DO UPDATE SET station_id = excluded.station_id
                    """, productId, stationId);
        }
    }

    private StationView find(UUID id) {
        return stations().stream().filter(station -> station.id().equals(id)).findFirst()
                .orElseThrow(() -> new UnknownDiningEntityException("station", id));
    }

    private TableView findTable(UUID id) {
        List<TableView> found = jdbc.query("SELECT id, branch_id, name, area, seats, grid_x, grid_y, active FROM dining_table WHERE id = ?",
                (rs, row) -> new TableView(rs.getObject("id", UUID.class), rs.getObject("branch_id", UUID.class), rs.getString("name"),
                        rs.getString("area"), rs.getInt("seats"), rs.getInt("grid_x"), rs.getInt("grid_y"), rs.getBoolean("active")), id);
        if (found.isEmpty()) {
            throw new UnknownDiningEntityException("table", id);
        }
        return found.get(0);
    }

    private static void saveTable(Runnable write) {
        try {
            write.run();
        } catch (DuplicateKeyException taken) {
            throw new InvalidDiningException("another active table of the branch has that name or that place");
        }
    }

    private static void saveStation(Runnable write) {
        try {
            write.run();
        } catch (DuplicateKeyException taken) {
            throw new InvalidDiningException("another active station has that name");
        }
    }

    private static String requireName(String text, String field) {
        if (text == null || text.isBlank() || text.strip().length() > MAX_NAME) {
            throw new InvalidDiningException(field + " must have 1 to " + MAX_NAME + " characters");
        }
        return text.strip();
    }

    private static String optionalName(String text) {
        return text == null || text.isBlank() ? null : requireName(text, "area");
    }

    private static int requireRange(Integer value, int min, int max, String field) {
        if (value == null || value < min || value > max) {
            throw new InvalidDiningException(field + " must be between " + min + " and " + max);
        }
        return value;
    }
}
