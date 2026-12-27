package io.github.mauriciotorrez1.pos.core.integrations;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Keeps the webhooks from being turned against the core or its network (server-side request forgery, ADR 0157). A URL
 * must be HTTPS, without a user or password in it, and every address its host resolves to must be public: never
 * loopback, private, link-local (where the cloud metadata server lives), carrier-grade NAT, multicast or unspecified.
 * The addresses are checked when the URL is saved and again right before every delivery, so a name that later points
 * at a private address is refused too.
 */
public class WebhookUrlPolicy {

    /** The reason a URL or an address was refused, as stored in the delivery log. */
    public static final String BLOCKED = "blocked_address";

    private static final Set<String> BLOCKED_NAMES = Set.of("localhost", "metadata", "metadata.google.internal");

    /** Resolves a host name to its addresses; tests pass a fake. */
    @FunctionalInterface
    public interface Resolver {
        /**
         * Resolves a host.
         *
         * @param host the name or literal address
         * @return every address of the host
         * @throws UnknownHostException if it has none
         */
        List<InetAddress> resolve(String host) throws UnknownHostException;
    }

    private final Resolver resolver;
    private final boolean allowLocalTargets;

    /**
     * Creates the policy.
     *
     * @param resolver          where host names are resolved
     * @param allowLocalTargets {@code true} only in the tests of the core, to deliver to a local HTTP receiver
     */
    public WebhookUrlPolicy(Resolver resolver, boolean allowLocalTargets) {
        this.resolver = resolver;
        this.allowLocalTargets = allowLocalTargets;
    }

    /**
     * Creates the policy of production: the system resolver and no local targets.
     *
     * @return the strict policy
     */
    public static WebhookUrlPolicy strict() {
        return new WebhookUrlPolicy(host -> List.of(InetAddress.getAllByName(host)), false);
    }

    /**
     * Checks the shape of a URL and that its host is public.
     *
     * @param url the text the owner wrote
     * @return the URL
     * @throws InvalidIntegrationRequestException if it is not HTTPS, has credentials or a fragment, or its host is not
     *                                            public
     */
    public URI check(String url) {
        URI uri = parse(url);
        checkAddresses(uri);
        return uri;
    }

    /**
     * Checks the shape of a URL without resolving its host.
     *
     * @param url the text the owner wrote
     * @return the URL
     * @throws InvalidIntegrationRequestException if it is not a valid HTTPS URL
     */
    public URI parse(String url) {
        if (url == null || url.isBlank() || url.length() > 2000) {
            throw new InvalidIntegrationRequestException("url must be an https URL of at most 2000 characters");
        }
        URI uri;
        try {
            uri = new URI(url.strip());
        } catch (URISyntaxException notAUrl) {
            throw new InvalidIntegrationRequestException("url is not a valid URL");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        boolean secure = scheme.equals("https") || (allowLocalTargets && scheme.equals("http"));
        if (!secure || uri.getHost() == null || uri.getRawUserInfo() != null || uri.getRawFragment() != null) {
            throw new InvalidIntegrationRequestException("url must be https://host/path, without a user, a password or a fragment");
        }
        String host = uri.getHost().toLowerCase(Locale.ROOT);
        if (!allowLocalTargets && (BLOCKED_NAMES.contains(host) || host.endsWith(".localhost") || host.endsWith(".internal"))) {
            throw new InvalidIntegrationRequestException("url must point at a public host");
        }
        return uri;
    }

    /**
     * Resolves the host of a URL and checks every address.
     *
     * @param uri a URL that passed {@link #parse}
     * @throws InvalidIntegrationRequestException if the host does not resolve or one of its addresses is not public
     */
    public void checkAddresses(URI uri) {
        List<InetAddress> addresses;
        try {
            addresses = resolver.resolve(uri.getHost());
        } catch (UnknownHostException unknown) {
            throw new InvalidIntegrationRequestException("The host of url does not resolve");
        }
        if (addresses.isEmpty()) {
            throw new InvalidIntegrationRequestException("The host of url does not resolve");
        }
        if (!allowLocalTargets && addresses.stream().anyMatch(address -> !isPublic(address))) {
            throw new InvalidIntegrationRequestException("url must point at a public address");
        }
    }

    /**
     * Tells whether an address may receive a webhook.
     *
     * @param address the address
     * @return {@code false} for loopback, private, link-local, carrier-grade NAT, unique-local, multicast, unspecified
     *         and IPv4-mapped forms of them
     */
    static boolean isPublic(InetAddress address) {
        if (address instanceof Inet6Address v6) {
            byte[] bytes = v6.getAddress();
            if (isIpv4Mapped(bytes)) {
                try {
                    return isPublic(InetAddress.getByAddress(new byte[]{bytes[12], bytes[13], bytes[14], bytes[15]}));
                } catch (UnknownHostException impossible) {
                    return false;
                }
            }
            boolean uniqueLocal = (bytes[0] & 0xfe) == 0xfc;
            boolean documentation = (bytes[0] & 0xff) == 0x20 && (bytes[1] & 0xff) == 0x01 && (bytes[2] & 0xff) == 0x0d && (bytes[3] & 0xff) == 0xb8;
            if (uniqueLocal || documentation) {
                return false;
            }
        }
        if (address.isLoopbackAddress() || address.isAnyLocalAddress() || address.isLinkLocalAddress()
                || address.isSiteLocalAddress() || address.isMulticastAddress()) {
            return false;
        }
        if (address instanceof Inet4Address) {
            byte[] bytes = address.getAddress();
            int first = bytes[0] & 0xff;
            int second = bytes[1] & 0xff;
            boolean carrierNat = first == 100 && second >= 64 && second <= 127;
            boolean thisNetwork = first == 0;
            boolean benchmark = first == 198 && (second == 18 || second == 19);
            boolean reserved = first >= 240;
            return !(carrierNat || thisNetwork || benchmark || reserved);
        }
        return true;
    }

    private static boolean isIpv4Mapped(byte[] bytes) {
        for (int i = 0; i < 10; i++) {
            if (bytes[i] != 0) {
                return false;
            }
        }
        return (bytes[10] & 0xff) == 0xff && (bytes[11] & 0xff) == 0xff;
    }
}
