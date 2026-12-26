package io.github.mauriciotorrez1.pos.core.branches;

import java.util.List;
import java.util.UUID;

/**
 * A branch as the panel shows it, with its registers.
 *
 * @param id        the branch
 * @param code      its code, 1 to 10 uppercase letters or digits; it never changes
 * @param name      its display name
 * @param main      whether it is the main branch, where every record without a register counts
 * @param registers its registers, by code
 */
public record BranchView(UUID id, String code, String name, boolean main, List<RegisterView> registers) {

    /**
     * A register of a branch.
     *
     * @param id       the register
     * @param code     its code, which prefixes its folios
     * @param name     its display name
     * @param enrolled whether a device was enrolled with its key
     * @param revoked  whether its device credential was revoked
     */
    public record RegisterView(UUID id, String code, String name, boolean enrolled, boolean revoked) {
    }
}
