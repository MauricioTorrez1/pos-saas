package io.github.mauriciotorrez1.pos.core.alerts;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** The names and roles of the people of the current business, for the explanations of the alerts. */
@Component
class StaffNames {

    /** The name shown when a register uploaded a person the core does not know. */
    static final String UNKNOWN = "Una persona que el núcleo no conoce";

    private final JdbcTemplate jdbc;

    StaffNames(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Reads the people of the business. Runs in the caller's transaction, so in its business.
     *
     * @return every person by id
     */
    Directory load() {
        Map<UUID, Person> people = new HashMap<>();
        jdbc.query("SELECT id, display_name, role FROM app_user", row -> {
            people.put(row.getObject(1, UUID.class), new Person(row.getString(2), row.getString(3)));
        });
        return new Directory(people);
    }

    /**
     * A person of the business.
     *
     * @param name the name shown in the panel
     * @param role the built-in role: owner, manager or cashier
     */
    record Person(String name, String role) {
    }

    /**
     * The people of one business, looked up by id.
     *
     * @param people every person by id
     */
    record Directory(Map<UUID, Person> people) {

        /**
         * Returns the name of a person.
         *
         * @param id the person, possibly {@code null}
         * @return the name, or {@link #UNKNOWN}
         */
        String nameOf(UUID id) {
            Person person = id == null ? null : people.get(id);
            return person == null ? UNKNOWN : person.name();
        }

        /**
         * Tells whether a person is an owner of the business.
         *
         * @param id the person, possibly {@code null}
         * @return {@code true} only for a known owner
         */
        boolean isOwner(UUID id) {
            Person person = id == null ? null : people.get(id);
            return person != null && "owner".equals(person.role());
        }
    }
}
