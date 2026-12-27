package io.github.mauriciotorrez1.pos.core.dining;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * What a register reads whole from {@code GET /sync/business-setup} (ADR 0157, {@code business-setup-response.schema.json}):
 * the modules of the business, the active tables of the register's branch and the active stations with their products.
 */
@Service
public class BusinessSetup {

    private final JdbcTemplate jdbc;
    private final BusinessModules modules;
    private final DiningLayout layout;

    BusinessSetup(JdbcTemplate jdbc, BusinessModules modules, DiningLayout layout) {
        this.jdbc = jdbc;
        this.modules = modules;
        this.layout = layout;
    }

    /**
     * The setup of the business as a register sees it.
     *
     * @param modules  {@code dining} and {@code pharmacy}, each on or off
     * @param tables   the active tables of its branch
     * @param stations the active stations, by position
     */
    public record Setup(Map<String, Boolean> modules, List<Table> tables, List<Station> stations) {
    }

    /**
     * A table as the register places it.
     *
     * @param id    the table
     * @param name  its name
     * @param area  its area, or null
     * @param seats its seats
     * @param x     its column
     * @param y     its row
     */
    public record Table(UUID id, String name, String area, int seats, int x, int y) {
    }

    /**
     * A station as the register prints to it.
     *
     * @param id         the station
     * @param name       its name
     * @param productIds the products it prepares
     */
    public record Station(UUID id, String name, List<UUID> productIds) {
    }

    /**
     * Reads the setup for a register.
     *
     * @param registerId the register that asks
     * @return its setup
     * @throws UnknownDiningEntityException if the business has no such register
     */
    @Transactional(readOnly = true)
    public Setup forRegister(UUID registerId) {
        List<UUID> branch = jdbc.queryForList("SELECT branch_id FROM register WHERE id = ?", UUID.class, registerId);
        if (branch.isEmpty()) {
            throw new UnknownDiningEntityException("register", registerId);
        }
        List<Table> tables = layout.tables(branch.get(0)).stream().filter(DiningLayout.TableView::active)
                .map(table -> new Table(table.id(), table.name(), table.area(), table.seats(), table.x(), table.y())).toList();
        List<Station> stations = layout.stations().stream().filter(DiningLayout.StationView::active)
                .map(station -> new Station(station.id(), station.name(), station.productIds())).toList();
        return new Setup(modules.list(), tables, stations);
    }
}
