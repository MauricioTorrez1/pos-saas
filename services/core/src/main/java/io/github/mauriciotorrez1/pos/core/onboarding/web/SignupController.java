package io.github.mauriciotorrez1.pos.core.onboarding.web;

import io.github.mauriciotorrez1.pos.core.identity.AccountAlreadyExistsException;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderNotConfiguredException;
import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderUnavailableException;
import io.github.mauriciotorrez1.pos.core.invoicing.ProofOfWork;
import io.github.mauriciotorrez1.pos.core.onboarding.SignupRefusedException;
import io.github.mauriciotorrez1.pos.core.onboarding.SignupService;
import io.github.mauriciotorrez1.pos.core.onboarding.SignupService.SignupRequest;
import io.github.mauriciotorrez1.pos.core.onboarding.SignupService.SignupResult;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/**
 * The public sign-up (F4-01, ADR 0156). It takes no session: each sign-up needs a solved bot challenge, and the core
 * limits how many it accepts. Every answer is {@code no-store}.
 */
@RestController
class SignupController {

    private final SignupService signups;
    private final ProofOfWork proofOfWork;

    SignupController(SignupService signups, ProofOfWork proofOfWork) {
        this.signups = signups;
        this.proofOfWork = proofOfWork;
    }

    /**
     * Hands out a bot challenge.
     *
     * @return the challenge and how many leading zero bits its hash needs
     */
    @GetMapping("/public/signup/challenge")
    ResponseEntity<ProofOfWork.Challenge> challenge() {
        return noStore(HttpStatus.OK).body(proofOfWork.issue());
    }

    /**
     * Creates a business and sends its owner the e-mail to set a password.
     *
     * @param key     a UUIDv7 chosen by the page; it becomes the id of the business
     * @param request what the visitor filled in, with the solved challenge
     * @return 201 with the business, or 200 when the key was already used for it
     */
    @PostMapping(path = "/public/signup", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<SignupResult> signUp(@RequestHeader(name = "Idempotency-Key", required = false) String key,
                                        @RequestBody SignupBody request) {
        if (request == null || request.challenge() == null || request.solution() == null) {
            throw new SignupRefusedException(SignupRefusedException.Reason.INVALID_REQUEST, "Send the solved challenge");
        }
        if (!proofOfWork.redeem(request.challenge(), request.solution())) {
            throw new SignupRefusedException(SignupRefusedException.Reason.CHALLENGE_FAILED, "The bot check failed or expired");
        }
        SignupResult result = signups.signUp(uuid(key), new SignupRequest(request.ownerName(), request.email(),
                request.businessName(), request.slug(), request.rfc(), request.businessType()));
        return noStore(result.replayed() ? HttpStatus.OK : HttpStatus.CREATED).body(result);
    }

    private static UUID uuid(String key) {
        try {
            return key == null ? null : UUID.fromString(key);
        } catch (IllegalArgumentException malformed) {
            return null;
        }
    }

    @ExceptionHandler(SignupRefusedException.class)
    ResponseEntity<ProblemDetail> refused(SignupRefusedException refused) {
        return problem(HttpStatus.valueOf(refused.reason().status()), refused.reason().code(), refused.getMessage());
    }

    @ExceptionHandler(ProofOfWork.TooManyRequestsException.class)
    ResponseEntity<ProblemDetail> tooManyChallenges(ProofOfWork.TooManyRequestsException tooMany) {
        return problem(HttpStatus.TOO_MANY_REQUESTS, "too_many_attempts", "Too many attempts. Try again later.");
    }

    @ExceptionHandler(AccountAlreadyExistsException.class)
    ResponseEntity<ProblemDetail> accountExists(AccountAlreadyExistsException exists) {
        return problem(HttpStatus.CONFLICT, "account_exists", "That address already has an account. Sign in instead.");
    }

    @ExceptionHandler(IdentityProviderNotConfiguredException.class)
    ResponseEntity<ProblemDetail> notConfigured(IdentityProviderNotConfiguredException missing) {
        return problem(HttpStatus.SERVICE_UNAVAILABLE, "signup_not_configured", "Sign-up is not available here.");
    }

    @ExceptionHandler(IdentityProviderUnavailableException.class)
    ResponseEntity<ProblemDetail> providerDown(IdentityProviderUnavailableException down) {
        return problem(HttpStatus.BAD_GATEWAY, "identity_provider_unavailable", "Try again in a few minutes.");
    }

    private static ResponseEntity.BodyBuilder noStore(HttpStatus status) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore());
    }

    private static ResponseEntity<ProblemDetail> problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return noStore(status).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);
    }

    /**
     * Body of {@code POST /public/signup}. Its {@code toString} hides what the visitor typed.
     *
     * @param ownerName    the name of the person
     * @param email        their e-mail address
     * @param businessName the name of the business
     * @param slug         the short name of the business
     * @param rfc          the RFC, or {@code null}
     * @param businessType {@code hardware}, {@code ice_cream} or {@code other}
     * @param challenge    the challenge handed out
     * @param solution     the nonce that solves it
     */
    record SignupBody(String ownerName, String email, String businessName, String slug, String rfc, String businessType,
                      String challenge, String solution) {

        @Override
        public String toString() {
            return "SignupBody[redacted]";
        }
    }
}
