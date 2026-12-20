package io.github.mauriciotorrez1.pos.core.identity;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.WriterException;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;
import java.awt.image.BufferedImage;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Clock;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import javax.imageio.ImageIO;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/**
 * The operator command that connects the register of the store to the core while production has no sign-in (E1-82,
 * ADR 0117). The owner runs it from their PC inside the image of the core:
 *
 * <pre>
 * docker run --rm -e BOOTSTRAP_DB_PASSWORD -v "${PWD}:/work" --entrypoint java pos-core -cp core.jar \
 *   io.github.mauriciotorrez1.pos.core.identity.StoreBootstrapCommand \
 *   --db-url jdbc:postgresql://HOST:5432/postgres?sslmode=require --db-user USER --core-url https://CORE --png /work/caja.png
 * </pre>
 *
 * <p>The password of the database comes only from the variable {@code BOOTSTRAP_DB_PASSWORD}, never from an argument,
 * so it is not left in the history of the shell or in the list of processes. It prints the QR and the key, and nothing
 * else secret.
 */
public final class StoreBootstrapCommand {

    /** The variable that holds the password of the migrator. */
    static final String PASSWORD_VARIABLE = "BOOTSTRAP_DB_PASSWORD";

    private static final ZoneId STORE_ZONE = ZoneId.of("America/Mexico_City");
    private static final DateTimeFormatter EXPIRY = DateTimeFormatter.ofPattern("HH:mm 'del' d/MM/yyyy", Locale.forLanguageTag("es-MX"));
    private static final int PNG_PIXELS_PER_MODULE = 10;
    private static final int QUIET_ZONE_MODULES = 2;
    private static final String USAGE = """
            Uso: StoreBootstrapCommand --db-url URL --db-user USUARIO --core-url https://NUCLEO [--png ARCHIVO]
                   [--tenant-name NOMBRE] [--branch-code CODIGO] [--branch-name NOMBRE]
                   [--register-code CODIGO] [--register-name NOMBRE]
            La contraseña de la base va en la variable BOOTSTRAP_DB_PASSWORD.""";

    private StoreBootstrapCommand() {
    }

    /**
     * Runs the command.
     *
     * @param args the options described in {@link #USAGE}
     */
    public static void main(String[] args) {
        System.setProperty("java.awt.headless", "true");
        // The container has no locale, so the blocks of the QR need UTF-8 said out loud.
        PrintStream out = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
        PrintStream err = new PrintStream(new FileOutputStream(FileDescriptor.err), true, StandardCharsets.UTF_8);
        System.exit(run(args, System.getenv()::get, out, err));
    }

    /**
     * Runs the command without exiting, so a test can call it.
     *
     * @param args        the options
     * @param environment reads a variable of the environment
     * @param out         where the QR and the key go
     * @param err         where the errors go
     * @return the exit status: 0 when the key was issued
     */
    static int run(String[] args, Function<String, String> environment, PrintStream out, PrintStream err) {
        Map<String, String> options;
        try {
            options = parse(args);
        } catch (IllegalArgumentException e) {
            err.println(e.getMessage());
            err.println(USAGE);
            return 2;
        }
        String password = environment.apply(PASSWORD_VARIABLE);
        if (password == null || password.isEmpty()) {
            err.println("Falta la variable " + PASSWORD_VARIABLE + " con la contraseña del migrador.");
            return 2;
        }
        Optional<String> coreUrl = coreUrlOf(options.get("core-url"));
        if (coreUrl.isEmpty()) {
            err.println("--core-url debe ser la dirección https del núcleo, como https://pos-core-123.us-east1.run.app");
            return 2;
        }
        try {
            StoreBootstrap.StorePlan plan = new StoreBootstrap.StorePlan(options.getOrDefault("tenant-name", "Tlapalería"),
                    options.getOrDefault("branch-code", "MATRIZ"), options.getOrDefault("branch-name", "Matriz"),
                    options.getOrDefault("register-code", "C1"), options.getOrDefault("register-name", "Caja 1"));
            DriverManagerDataSource dataSource = new DriverManagerDataSource(options.get("db-url"), options.get("db-user"), password);
            StoreBootstrap.BootstrapResult result = new StoreBootstrap(dataSource, Clock.systemUTC()).run(plan);
            String payload = qrPayload(coreUrl.get(), result.key());
            BitMatrix qr = encode(payload);
            printResult(out, plan, result, qr);
            if (options.containsKey("png")) {
                writePng(qr, Path.of(options.get("png")));
                out.println("QR guardado también en " + options.get("png"));
            }
            return 0;
        } catch (IllegalArgumentException | IllegalStateException e) {
            err.println("No se emitió ninguna clave: " + e.getMessage());
            return 1;
        } catch (RuntimeException | IOException e) {
            // The message of a driver error can name the host, never the password, which is not in the URL.
            err.println("No se emitió ninguna clave: " + e.getClass().getSimpleName() + ": " + e.getMessage());
            return 1;
        }
    }

    /**
     * What the QR holds: the address of the core and, after {@code #}, the key. A browser never sends the part after
     * {@code #}, so a phone that opens the QR leaves the key in no log.
     *
     * @param coreUrl the address of the core, without a slash at the end
     * @param key     the key, such as {@code K7M4-Q2XP}
     * @return the text of the QR
     */
    static String qrPayload(String coreUrl, String key) {
        return coreUrl + "#" + key;
    }

    /**
     * Checks the address of the core: https, or http on this computer for development.
     *
     * @param value the option as given
     * @return the address without a slash at the end, or empty if it is not valid
     */
    static Optional<String> coreUrlOf(String value) {
        if (value == null) {
            return Optional.empty();
        }
        try {
            URI uri = new URI(value.strip());
            boolean local = "localhost".equals(uri.getHost()) || "127.0.0.1".equals(uri.getHost());
            boolean allowed = "https".equals(uri.getScheme()) || ("http".equals(uri.getScheme()) && local);
            if (!allowed || uri.getHost() == null || uri.getQuery() != null || uri.getFragment() != null) {
                return Optional.empty();
            }
            return Optional.of(value.strip().replaceAll("/+$", ""));
        } catch (URISyntaxException e) {
            return Optional.empty();
        }
    }

    private static Map<String, String> parse(String[] args) {
        Map<String, String> options = new HashMap<>();
        for (int i = 0; i < args.length; i += 2) {
            if (!args[i].startsWith("--") || i + 1 >= args.length) {
                throw new IllegalArgumentException("Opción incompleta: " + args[i]);
            }
            options.put(args[i].substring(2), args[i + 1]);
        }
        for (String required : new String[] {"db-url", "db-user", "core-url"}) {
            if (!options.containsKey(required)) {
                throw new IllegalArgumentException("Falta --" + required);
            }
        }
        return options;
    }

    private static BitMatrix encode(String payload) {
        try {
            return new QRCodeWriter().encode(payload, BarcodeFormat.QR_CODE, 0, 0, Map.of(
                    EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M,
                    EncodeHintType.MARGIN, QUIET_ZONE_MODULES,
                    EncodeHintType.CHARACTER_SET, StandardCharsets.UTF_8.name()));
        } catch (WriterException e) {
            throw new IllegalStateException("The QR could not be drawn", e);
        }
    }

    private static void printResult(PrintStream out, StoreBootstrap.StorePlan plan, StoreBootstrap.BootstrapResult result, BitMatrix qr) {
        out.println();
        out.println(describe("Negocio", plan.tenantName(), result.createdTenant()));
        out.println(describe("Sucursal", plan.branchCode() + " · " + plan.branchName(), result.createdBranch()));
        out.println(describe("Caja", plan.registerCode() + " · " + plan.registerName(), result.createdRegister()));
        out.println();
        out.print(asText(qr));
        out.println();
        out.println("Clave: " + result.key());
        out.println("Sirve una sola vez y caduca a las " + EXPIRY.format(result.expiresAt().atZone(STORE_ZONE)) + " (hora del centro).");
        out.println("En la caja: F1 Administración → F10 Conectar a la nube.");
    }

    private static String describe(String what, String name, boolean created) {
        return what + ": " + name + (created ? " (creada ahora)" : " (ya existía)");
    }

    /**
     * Draws the QR with half blocks, two rows of modules per line. The light modules are the filled ones, so the QR
     * reads right on the dark background of PowerShell and Windows Terminal.
     *
     * @param qr the modules, with their quiet zone
     * @return the lines of the drawing
     */
    static String asText(BitMatrix qr) {
        StringBuilder text = new StringBuilder();
        for (int y = 0; y < qr.getHeight(); y += 2) {
            for (int x = 0; x < qr.getWidth(); x++) {
                boolean topLight = !qr.get(x, y);
                boolean bottomLight = y + 1 >= qr.getHeight() || !qr.get(x, y + 1);
                text.append(topLight && bottomLight ? '█' : topLight ? '▀' : bottomLight ? '▄' : ' ');
            }
            text.append(System.lineSeparator());
        }
        return text.toString();
    }

    private static void writePng(BitMatrix qr, Path file) throws IOException {
        BufferedImage image = new BufferedImage(qr.getWidth() * PNG_PIXELS_PER_MODULE, qr.getHeight() * PNG_PIXELS_PER_MODULE, BufferedImage.TYPE_BYTE_BINARY);
        for (int y = 0; y < image.getHeight(); y++) {
            for (int x = 0; x < image.getWidth(); x++) {
                image.setRGB(x, y, qr.get(x / PNG_PIXELS_PER_MODULE, y / PNG_PIXELS_PER_MODULE) ? 0x000000 : 0xFFFFFF);
            }
        }
        if (!ImageIO.write(image, "png", file.toFile())) {
            throw new IOException("No PNG writer is available");
        }
    }
}
