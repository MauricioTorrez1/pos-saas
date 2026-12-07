package io.github.mauriciotorrez1.pos.core.customers;

/**
 * One rule a customer breaks, named so a screen can show it next to its field.
 *
 * @param field the field, such as {@code phone} or {@code fiscal.rfc}
 * @param code  what is wrong: {@code required}, {@code invalid_format}, {@code too_long} or a fiscal rule code
 */
public record CustomerFieldError(String field, String code) {
}
