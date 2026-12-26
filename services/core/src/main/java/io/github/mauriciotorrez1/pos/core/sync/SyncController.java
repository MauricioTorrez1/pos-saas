package io.github.mauriciotorrez1.pos.core.sync;

import com.fasterxml.jackson.annotation.JsonInclude;
import io.github.mauriciotorrez1.pos.core.identity.DeviceCredentialService;
import io.github.mauriciotorrez1.pos.core.identity.DeviceIdentity;
import io.github.mauriciotorrez1.pos.events.RegisterDataReceived;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/**
 * {@code POST /sync/push}: receives the batch of a register (RF-021). The register authenticates with
 * its device credential (ADR 0054), and the business and the register are the ones of that credential:
 * a body that names another business is refused, and one that names another register gets 403. The
 * answer follows {@code sync-push-response.schema.json}: HTTP 200 with a result per operation handled,
 * or a problem (400, 403, 503) that means nothing was confirmed. {@code GET /sync/pull} gives the register
 * what changed in the catalog, prices and permissions since its cursor (RF-023), in the business of its credential.
 */
@RestController
class SyncController {

    private static final Set<String> PULL_PARAMETERS = Set.of("cursor", "limit");

    private final SyncPushService service;
    private final SyncPullService pullService;
    private final DeviceCredentialService devices;
    private final ApplicationEventPublisher events;

    SyncController(SyncPushService service, SyncPullService pullService, DeviceCredentialService devices,
                   ApplicationEventPublisher events) {
        this.service = service;
        this.pullService = pullService;
        this.devices = devices;
        this.events = events;
    }

    /**
     * Gives the next page of changes after a cursor, as in {@code sync-pull-response.schema.json}. The business is
     * the one of the device credential (ADR 0054). The same cursor gives the same changes, so a register that lost the answer asks again.
     *
     * @param parameters the query: {@code cursor} (the {@code nextCursor} of the last page applied, absent to start)
     *                   and {@code limit} (1 to 500, 200 if absent)
     * @return 200 with the page; 400 for a bad query; 409 if the cursor is ahead of the core
     */
    @GetMapping(path = "/sync/pull", produces = MediaType.APPLICATION_JSON_VALUE)
    PullResponse pull(@RequestParam Map<String, String> parameters) {
        Integer limit = parsePullQuery(parameters);
        SyncPullService.Page page = pullService.pull(parameters.get("cursor"), limit);
        return new PullResponse(changesOf(page), page.nextCursor(), page.hasMore());
    }

    /**
     * Gives the next page of the branch feed of the register's branch, with its branch and every branch of the business,
     * as in {@code sync-branch-pull-response.schema.json} (ADR 0151). Only registers that know the transfers, lots and
     * serials ask for it; its cursor is its own.
     *
     * @param parameters     the query: {@code cursor} and {@code limit}, as in the pull
     * @param authentication the register that authenticated with its device credential
     * @return 200 with the page; 400 for a bad query; 409 if the cursor is ahead of the core
     */
    @GetMapping(path = "/sync/branch-pull", produces = MediaType.APPLICATION_JSON_VALUE)
    BranchPullResponse branchPull(@RequestParam Map<String, String> parameters, Authentication authentication) {
        DeviceIdentity device = (DeviceIdentity) authentication.getPrincipal();
        SyncPullService.BranchPage page = pullService.pullBranch(device.registerId(), parameters.get("cursor"), parsePullQuery(parameters));
        return new BranchPullResponse(directoryEntry(page.branch()), page.branches().stream().map(SyncController::directoryEntry).toList(),
                changesOf(page.page()), page.page().nextCursor(), page.page().hasMore());
    }

    private static Integer parsePullQuery(Map<String, String> parameters) {
        parameters.keySet().forEach(name -> {
            if (!PULL_PARAMETERS.contains(name)) {
                throw new InvalidBatchException("Unexpected parameter " + name + ": the business comes from the device credential");
            }
        });
        if (!parameters.containsKey("limit")) {
            return null;
        }
        try {
            return Integer.valueOf(parameters.get("limit"));
        } catch (NumberFormatException notANumber) {
            throw new InvalidBatchException("limit must be a whole number");
        }
    }

    private static List<PullChange> changesOf(SyncPullService.Page page) {
        return page.changes().stream()
                .map(change -> new PullChange(change.seq(), change.entityType(), change.entityId().toString(),
                        change.deleted(), change.schemaVersion(), change.payload(), change.changedAt().toString()))
                .toList();
    }

    private static BranchEntry directoryEntry(SyncPullService.BranchEntry branch) {
        return new BranchEntry(branch.id().toString(), branch.code(), branch.name());
    }

    @ExceptionHandler(CursorAheadException.class)
    ResponseEntity<ProblemDetail> cursorAhead(CursorAheadException ahead) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, ahead.getMessage());
        problem.setProperty("code", "cursor_ahead");
        return ResponseEntity.status(HttpStatus.CONFLICT).body(problem);
    }

    /**
     * Applies a batch of up to 100 operations.
     *
     * @param body           the batch, as in {@code sync-push-request.schema.json}
     * @param authentication the register that authenticated with its device credential (ADR 0054)
     * @return 200 with a result per operation handled, 403 if the batch names another register, or 503 if the
     *         core could not handle even the first
     */
    @PostMapping(path = "/sync/push", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<?> push(@RequestBody JsonNode body, Authentication authentication) {
        DeviceIdentity device = (DeviceIdentity) authentication.getPrincipal();
        UUID claimed = claimedRegister(body);
        if (claimed != null && !claimed.equals(device.registerId())) {
            devices.recordRegisterMismatch(device, claimed);
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(ProblemDetail.forStatusAndDetail(HttpStatus.FORBIDDEN,
                    "The batch names a register other than the one of the credential. Nothing was confirmed."));
        }
        SyncPushService.PushOutcome outcome = service.push(body);
        if (outcome.stopped() && outcome.results().isEmpty()) {
            ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE,
                    "The core could not handle the batch. Nothing was confirmed; send it again later.");
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(problem);
        }
        if (!outcome.results().isEmpty()) {
            // The fraud alerts look at the new data later, on their own schedule (ADR 0146); this never delays the answer.
            events.publishEvent(new RegisterDataReceived(device.tenantId()));
        }
        return ResponseEntity.ok(new PushResponse(outcome.results()));
    }

    /** The register the batch names, or {@code null} if it names none or not a UUIDv7: the service refuses those with 400. */
    private static UUID claimedRegister(JsonNode body) {
        JsonNode claimed = body.isObject() ? body.get("registerId") : null;
        if (claimed == null || !claimed.isString()) {
            return null;
        }
        try {
            UUID id = UUID.fromString(claimed.asString());
            return id.version() == 7 ? id : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    @ExceptionHandler(InvalidBatchException.class)
    ProblemDetail invalidBatch(InvalidBatchException invalid) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, invalid.getMessage());
    }

    /**
     * The body of a 200 answer.
     *
     * @param results one result per operation handled
     */
    record PushResponse(List<SyncResult> results) {
    }

    /**
     * The body of a pull answer.
     *
     * @param changes    the changes after the cursor, ascending
     * @param nextCursor what to send next time
     * @param hasMore    whether the register should ask again right away
     */
    record PullResponse(List<PullChange> changes, String nextCursor, boolean hasMore) {
    }

    /**
     * The body of a branch pull answer (ADR 0151).
     *
     * @param branch     the branch of the register
     * @param branches   every branch of the business
     * @param changes    the changes of the branch feed after the cursor, ascending
     * @param nextCursor what to send next time
     * @param hasMore    whether the register should ask again right away
     */
    record BranchPullResponse(BranchEntry branch, List<BranchEntry> branches, List<PullChange> changes, String nextCursor,
                              boolean hasMore) {
    }

    /**
     * A branch of the directory.
     *
     * @param id   the branch
     * @param code its code
     * @param name its name
     */
    record BranchEntry(String id, String code, String name) {
    }

    /**
     * One change of a pull answer. The payload is absent for a deletion.
     *
     * @param seq           its number in the feed
     * @param entityType    the kind of entity
     * @param entityId      the id of the entity
     * @param deleted       whether it was removed
     * @param schemaVersion the version of the payload shape
     * @param payload       the whole state after the change, or null
     * @param changedAt     when it was published
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record PullChange(long seq, String entityType, String entityId, boolean deleted, int schemaVersion, JsonNode payload,
                      String changedAt) {
    }
}
