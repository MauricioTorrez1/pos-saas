package io.github.mauriciotorrez1.pos.core.identity.web;

import io.github.mauriciotorrez1.pos.core.identity.DeviceCredentialService;
import io.github.mauriciotorrez1.pos.core.identity.Enrollment;
import io.github.mauriciotorrez1.pos.core.identity.EnrollmentService;
import io.github.mauriciotorrez1.pos.core.identity.IssuedEnrollmentCode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** Registration of physical registers (F0-15, ADR 0043). */
@RestController
@RequestMapping("/registers")
class RegistersController {

    private final CurrentActor currentActor;
    private final EnrollmentService enrollment;
    private final DeviceCredentialService devices;

    RegistersController(CurrentActor currentActor, EnrollmentService enrollment, DeviceCredentialService devices) {
        this.currentActor = currentActor;
        this.enrollment = enrollment;
        this.devices = devices;
    }

    /**
     * Revokes the device credential of a register, so it stops sending at once. Revoking twice is fine.
     *
     * @param id  the register to stop
     * @param jwt the token of the owner or manager
     */
    @PostMapping("/{id}/revoke")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void revoke(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        devices.revoke(currentActor.of(jwt), id);
    }

    /**
     * Issues a one-time enrollment code for a register that does not exist yet.
     *
     * @param request the branch, code and name of the future register
     * @param jwt     the token of the owner or manager
     * @return 201 with the code, which is shown only once and never cached
     */
    @PostMapping("/enrollment-codes")
    ResponseEntity<IssuedEnrollmentCode> issueCode(@RequestBody IssueCodeRequest request, @AuthenticationPrincipal Jwt jwt) {
        IssuedEnrollmentCode issued = enrollment.issue(currentActor.of(jwt), request.branchId(),
                request.registerCode(), request.registerName());
        return ResponseEntity.status(HttpStatus.CREATED).cacheControl(CacheControl.noStore()).body(issued);
    }

    /**
     * Enrolls a register with its key. It needs no token: the key is the credential, it works once, it expires, and
     * wrong keys are limited (ADR 0117). The business is found from the key itself.
     *
     * @param request the key typed or scanned on the register, and the id of this attempt
     * @param http    the request, for the address of the caller
     * @return 201 with the register, its device token (shown only once) and the PIN hashes
     */
    @PostMapping("/enroll")
    ResponseEntity<Enrollment> enroll(@RequestBody EnrollRequest request, HttpServletRequest http) {
        Enrollment result = enrollment.enroll(request.code(), request.requestId(), http.getRemoteAddr());
        return ResponseEntity.status(HttpStatus.CREATED).cacheControl(CacheControl.noStore()).body(result);
    }

    /**
     * Body of {@code POST /registers/enrollment-codes}.
     *
     * @param branchId     the branch of the future register
     * @param registerCode the code of the register: 1 to 10 uppercase letters or digits
     * @param registerName the display name of the register
     */
    record IssueCodeRequest(UUID branchId, String registerCode, String registerName) {
    }

    /**
     * Body of {@code POST /registers/enroll}. It hides the key from {@code toString}.
     *
     * @param code      the enrollment key, such as {@code K7M4-Q2XP}
     * @param requestId the UUIDv7 the register made for this attempt; repeating it after a lost answer is safe
     */
    record EnrollRequest(String code, UUID requestId) {

        @Override
        public String toString() {
            return "EnrollRequest[code=<redacted>, requestId=" + requestId + "]";
        }
    }
}
