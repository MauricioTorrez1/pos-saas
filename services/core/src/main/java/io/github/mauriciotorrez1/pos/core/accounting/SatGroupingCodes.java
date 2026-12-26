package io.github.mauriciotorrez1.pos.core.accounting;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * The official SAT grouping code, levels 1 and 2, read once from {@code sat/codigo_agrupador.csv} (Anexo 24 of the
 * RMF 2024). A grouping code outside this list is refused, so the XML the accountant sends always validates.
 */
@Component
public class SatGroupingCodes {

    private static final String RESOURCE = "/sat/codigo_agrupador.csv";

    private final Map<String, SatCode> byCode;

    SatGroupingCodes() {
        this.byCode = Collections.unmodifiableMap(load());
    }

    /**
     * Returns every code in catalog order.
     *
     * @return the codes
     */
    public List<SatCode> all() {
        return List.copyOf(byCode.values());
    }

    /**
     * Looks a code up.
     *
     * @param code such as {@code 601.84}
     * @return the entry, or empty if the SAT catalog does not have it
     */
    public Optional<SatCode> find(String code) {
        return Optional.ofNullable(byCode.get(code));
    }

    private static Map<String, SatCode> load() {
        Map<String, SatCode> codes = new LinkedHashMap<>();
        try (InputStream stream = SatGroupingCodes.class.getResourceAsStream(RESOURCE)) {
            if (stream == null) {
                throw new IllegalStateException("Missing resource " + RESOURCE);
            }
            BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.isBlank() || line.startsWith("#")) {
                    continue;
                }
                List<String> fields = splitCsv(line);
                if (fields.size() != 3) {
                    throw new IllegalStateException("Malformed grouping code line: " + line);
                }
                codes.put(fields.get(0), new SatCode(fields.get(0), Integer.parseInt(fields.get(1)), fields.get(2)));
            }
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
        return codes;
    }

    /** Splits one RFC 4180 line: fields may be quoted, and a doubled quote inside them is one quote. */
    static List<String> splitCsv(String line) {
        List<String> fields = new ArrayList<>();
        StringBuilder field = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < line.length(); i++) {
            char c = line.charAt(i);
            if (quoted) {
                if (c == '"' && i + 1 < line.length() && line.charAt(i + 1) == '"') {
                    field.append('"');
                    i++;
                } else if (c == '"') {
                    quoted = false;
                } else {
                    field.append(c);
                }
            } else if (c == '"') {
                quoted = true;
            } else if (c == ',') {
                fields.add(field.toString());
                field.setLength(0);
            } else {
                field.append(c);
            }
        }
        fields.add(field.toString());
        return fields;
    }
}
