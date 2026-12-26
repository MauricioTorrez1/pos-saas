package io.github.mauriciotorrez1.pos.core.accounting;

/**
 * One entry of the SAT grouping code (código agrupador, Anexo 24).
 *
 * @param code  the code, such as {@code 101} or {@code 101.01}
 * @param level 1 for a group, 2 for an account of the group
 * @param name  the official name
 */
public record SatCode(String code, int level, String name) {
}
