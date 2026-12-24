package io.github.mauriciotorrez1.pos.core.repairs;

import io.github.mauriciotorrez1.pos.core.invoicing.ProofOfWork;
import io.github.mauriciotorrez1.pos.core.repairs.RepairStatusFailures.ChallengeFailedException;
import io.github.mauriciotorrez1.pos.core.repairs.RepairStatusFailures.RepairNotFoundException;
import io.github.mauriciotorrez1.pos.core.repairs.RepairStatusFailures.TooManyAttemptsException;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * The public endpoints of the status page of a repair (F2-24, ADR 0137). They take no session: each lookup needs a
 * solved bot challenge, the folio and the customer's phone. Every answer is {@code no-store}, and a wrong folio and a
 * wrong phone get the same one.
 */
@RestController
class RepairStatusController {

    private final RepairStatusLookup lookup;
    private final ProofOfWork proofOfWork;

    RepairStatusController(RepairStatusLookup lookup, ProofOfWork proofOfWork) {
        this.lookup = lookup;
        this.proofOfWork = proofOfWork;
    }

    /**
     * Hands out a bot challenge.
     *
     * @return the challenge and how many leading zero bits its hash needs
     */
    @GetMapping("/public/repair-status/challenge")
    ResponseEntity<ProofOfWork.Challenge> challenge() {
        return noStore(HttpStatus.OK).body(proofOfWork.issue());
    }

    /**
     * Shows the state of the order of a folio and a phone.
     *
     * @param request the folio, the phone and the solved challenge
     * @return the state of the order and its dates
     */
    @PostMapping(path = "/public/repair-status/lookup", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<RepairStatusView> lookup(@RequestBody LookupRequest request) {
        if (request.folio() == null || request.phone() == null || request.challenge() == null || request.solution() == null) {
            throw new IncompleteRequestException();
        }
        if (!proofOfWork.redeem(request.challenge(), request.solution())) {
            throw new ChallengeFailedException();
        }
        return noStore(HttpStatus.OK).body(lookup.find(request.folio(), request.phone()));
    }

    private static ResponseEntity.BodyBuilder noStore(HttpStatus status) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore());
    }

    @ExceptionHandler(IncompleteRequestException.class)
    ResponseEntity<ProblemDetail> incomplete(IncompleteRequestException incomplete) {
        return problem(HttpStatus.BAD_REQUEST, "invalid_request", "Send the folio, the phone and the solved challenge.");
    }

    @ExceptionHandler(ChallengeFailedException.class)
    ResponseEntity<ProblemDetail> challengeFailed(ChallengeFailedException failed) {
        return problem(HttpStatus.FORBIDDEN, "challenge_failed", "The bot check failed or expired. Try again.");
    }

    @ExceptionHandler(RepairNotFoundException.class)
    ResponseEntity<ProblemDetail> notFound(RepairNotFoundException notFound) {
        return problem(HttpStatus.NOT_FOUND, "repair_not_found",
                "No repair has that folio and phone. An order received a few minutes ago may not have arrived yet.");
    }

    @ExceptionHandler({TooManyAttemptsException.class, ProofOfWork.TooManyRequestsException.class})
    ResponseEntity<ProblemDetail> tooMany(RuntimeException tooMany) {
        return problem(HttpStatus.TOO_MANY_REQUESTS, "too_many_attempts", "Too many attempts. Try again later.");
    }

    private static ResponseEntity<ProblemDetail> problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return noStore(status).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
    }

    /** A body without one of its four fields: a malformed request, not a wrong folio or phone. */
    static class IncompleteRequestException extends RuntimeException {

        IncompleteRequestException() {
            super("The repair status lookup is missing a field");
        }
    }

    /**
     * Body of {@code POST /public/repair-status/lookup}. Its {@code toString} hides the phone.
     *
     * @param folio the folio printed on the receipt
     * @param phone the phone the customer left with the device
     * @param challenge the challenge handed out
     * @param solution the nonce that solves it
     */
    record LookupRequest(String folio, String phone, String challenge, String solution) {

        @Override
        public String toString() {
            return "LookupRequest[redacted]";
        }
    }
}
