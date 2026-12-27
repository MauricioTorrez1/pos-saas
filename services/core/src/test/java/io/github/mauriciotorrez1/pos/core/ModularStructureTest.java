package io.github.mauriciotorrez1.pos.core;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.modulith.core.ApplicationModules;

class ModularStructureTest {

    private static final ApplicationModules MODULES = ApplicationModules.of(CoreApplication.class);

    // verify() also passes with no modules at all, so this test keeps it from passing empty. purchasing came with ADR 0089, repairs with ADR 0132, promotions with ADR 0141, alerts with ADR 0146, traceability with ADR 0148, accounting with ADR 0150, branches with ADR 0151, tenancy and onboarding with ADR 0156, storefront with ADR 0155, integrations with ADR 0157, dining with ADR 0158.
    @Test
    void containsTheModulesDecidedInAdr0001() {
        assertThat(MODULES.stream().map(module -> module.getIdentifier().toString()))
                .containsExactlyInAnyOrder(
                        "identity",
                        "catalog",
                        "sales",
                        "payments",
                        "cash",
                        "inventory",
                        "invoicing",
                        "sync",
                        "reporting",
                        "purchasing",
                        "customers",
                        "receivables",
                        "loyalty",
                        "repairs",
                        "promotions",
                        "alerts",
                        "traceability",
                        "accounting",
                        "branches",
                        "tenancy",
                        "onboarding",
                        "storefront",
                        "integrations",
                        "dining");
    }

    @Test
    void respectsTheBoundariesBetweenModules() {
        MODULES.verify();
    }
}
