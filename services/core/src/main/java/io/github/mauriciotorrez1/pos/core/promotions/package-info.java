/**
 * Promotions (F3-10, F3-12, ADR 0141): the rules the owner keeps, relayed to every register, and the evaluator that
 * applies them exactly as the register does without internet. The shared cases of {@code packages/contracts} run in
 * both languages.
 */
@ApplicationModule(displayName = "Promotions")
package io.github.mauriciotorrez1.pos.core.promotions;

import org.springframework.modulith.ApplicationModule;
