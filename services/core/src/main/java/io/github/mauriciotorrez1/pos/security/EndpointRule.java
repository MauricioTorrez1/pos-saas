package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.integrations.ApiScope;
import java.util.Objects;
import org.springframework.http.HttpMethod;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;

/**
 * One line of the endpoint table: who may call a method and path. A request that matches no line is
 * denied, so a new endpoint is closed until someone decides who may use it (ADR 0042).
 *
 * @param method     the HTTP method
 * @param pattern    the path pattern, such as {@code /products/{id}}
 * @param access     how the caller is checked
 * @param permission the permission required, only when {@code access} is {@link Access#PERMISSION}
 * @param scope      the scope of the API key required, only when {@code access} is {@link Access#API_KEY}
 */
public record EndpointRule(HttpMethod method, String pattern, Access access, Permission permission, ApiScope scope) {

    /** How a rule checks the caller. */
    public enum Access {
        /** Nobody has to sign in; the endpoint checks its own credential (such as an enrollment code). */
        PUBLIC,
        /** Only an enrolled register with a valid device credential; no person's token opens it. */
        DEVICE,
        /** Any signed-in user of a business, whatever the role. */
        AUTHENTICATED,
        /** Only the roles that hold {@link EndpointRule#permission()}. */
        PERMISSION,
        /** Only a program with an API key of the business that holds {@link EndpointRule#scope()} (F4-10, ADR 0154). */
        API_KEY
    }

    /** Checks that the rule is consistent. */
    public EndpointRule {
        Objects.requireNonNull(method, "method");
        Objects.requireNonNull(pattern, "pattern");
        Objects.requireNonNull(access, "access");
        if ((access == Access.PERMISSION) != (permission != null)) {
            throw new IllegalArgumentException("A permission is required exactly when access is PERMISSION");
        }
        if ((access == Access.API_KEY) != (scope != null)) {
            throw new IllegalArgumentException("A scope is required exactly when access is API_KEY");
        }
    }

    /**
     * Creates a rule for the roles that hold a permission.
     *
     * @param method     the HTTP method
     * @param pattern    the path pattern
     * @param permission the permission required
     * @return the rule
     */
    public static EndpointRule requires(HttpMethod method, String pattern, Permission permission) {
        return new EndpointRule(method, pattern, Access.PERMISSION, permission, null);
    }

    /**
     * Creates a rule for any signed-in user.
     *
     * @param method  the HTTP method
     * @param pattern the path pattern
     * @return the rule
     */
    public static EndpointRule authenticated(HttpMethod method, String pattern) {
        return new EndpointRule(method, pattern, Access.AUTHENTICATED, null, null);
    }

    /**
     * Creates a rule for an endpoint that only an enrolled register may call, with its device credential.
     *
     * @param method  the HTTP method
     * @param pattern the path pattern
     * @return the rule
     */
    public static EndpointRule device(HttpMethod method, String pattern) {
        return new EndpointRule(method, pattern, Access.DEVICE, null, null);
    }

    /**
     * Creates a rule for an endpoint without sign-in.
     *
     * @param method  the HTTP method
     * @param pattern the path pattern
     * @return the rule
     */
    public static EndpointRule open(HttpMethod method, String pattern) {
        return new EndpointRule(method, pattern, Access.PUBLIC, null, null);
    }

    /**
     * Creates a rule for an endpoint of the public API, which only an API key with a scope opens.
     *
     * @param method  the HTTP method
     * @param pattern the path pattern
     * @param scope   the scope the key must hold
     * @return the rule
     */
    public static EndpointRule apiKey(HttpMethod method, String pattern, ApiScope scope) {
        return new EndpointRule(method, pattern, Access.API_KEY, null, scope);
    }

    /**
     * Builds the matcher of this rule.
     *
     * @return a matcher for the method and path of the rule
     */
    RequestMatcher matcher() {
        return PathPatternRequestMatcher.withDefaults().matcher(method, pattern);
    }
}
