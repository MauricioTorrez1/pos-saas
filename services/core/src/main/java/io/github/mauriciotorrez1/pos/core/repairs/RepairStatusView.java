package io.github.mauriciotorrez1.pos.core.repairs;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;

/**
 * What the public status page of a repair shows (F2-24, ADR 0137): the state and its dates, nothing else. It carries no
 * name, phone, device, note or amount, because anyone who learns a folio and a phone number sees it.
 *
 * @param folio the folio of the order, such as {@code TLAP-RC1-00001}
 * @param status the current state, such as {@code in_repair}
 * @param receivedAt when the register received the device
 * @param updatedAt when the order reached its current state
 * @param history every change of state in order, each with its date
 * @param warrantyUntil the last day of the warranty of a delivered repair, or {@code null}
 */
public record RepairStatusView(String folio, String status, Instant receivedAt, Instant updatedAt, List<Step> history,
        LocalDate warrantyUntil) {

    /**
     * One change of state.
     *
     * @param status the state the order moved to
     * @param changedAt when it moved
     */
    public record Step(String status, Instant changedAt) {
    }
}
