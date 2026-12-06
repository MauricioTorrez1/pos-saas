package io.github.mauriciotorrez1.pos.core.invoicing;

import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.InvoiceInProgressException;
import io.github.mauriciotorrez1.pos.core.invoicing.InvoiceFailures.InvoiceNotIssuedException;
import io.github.mauriciotorrez1.pos.core.invoicing.ProofOfWork.TooManyRequestsException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.ChallengeFailedException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.InvalidLinkException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.NotSelfInvoiceableException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.TicketNotFoundException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceFailures.TooManyAttemptsException;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceService.FileKind;
import io.github.mauriciotorrez1.pos.core.invoicing.SelfInvoiceService.InvoiceFile;
import java.util.List;
import java.util.Locale;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * The public endpoints of the self-invoicing portal (F2-01, ADR 0085). They take no session: each lookup and each
 * stamping needs a solved bot challenge, the ticket code and its total. Every answer is {@code no-store}, and none
 * says whether a code exists for a total that does not match.
 */
@RestController
class SelfInvoiceController {

    private final SelfInvoiceService service;
    private final ProofOfWork proofOfWork;

    SelfInvoiceController(SelfInvoiceService service, ProofOfWork proofOfWork) {
        this.service = service;
        this.proofOfWork = proofOfWork;
    }

    /**
     * Hands out a bot challenge.
     *
     * @return the challenge and how many leading zero bits its hash needs
     */
    @GetMapping("/public/self-invoice/challenge")
    ResponseEntity<ProofOfWork.Challenge> challenge() {
        return noStore(HttpStatus.OK).body(proofOfWork.issue());
    }

    /**
     * Finds a ticket by its code and total.
     *
     * @param request the code, the total and the solved challenge
     * @return the ticket and whether it can be invoiced
     */
    @PostMapping(path = "/public/self-invoice/lookup", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<SelfInvoiceTicket> lookup(@RequestBody LookupRequest request) {
        redeem(request.challenge(), request.solution());
        return noStore(HttpStatus.OK).body(service.lookup(request.code(), request.totalCents()));
    }

    /**
     * Invoices a ticket to the buyer's fiscal data.
     *
     * @param request the code, the total, the solved challenge, the fiscal data and the acceptance of the notice
     * @return 201 with the invoice and its download link
     */
    @PostMapping(path = "/public/self-invoice", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<SelfInvoiceResult> issue(@RequestBody IssueRequest request) {
        if (!Boolean.TRUE.equals(request.privacyNoticeAccepted())) {
            throw new InvalidFiscalDataException(List.of(new FieldError("privacyNoticeAccepted", "required")));
        }
        redeem(request.challenge(), request.solution());
        InvoiceController.ReceiverRequest data = request.receiver();
        Receiver receiver = data == null ? null : new Receiver(data.legalName(), data.taxId(), data.taxRegime(),
                data.cfdiUse(), data.zipCode(), data.email());
        return noStore(HttpStatus.CREATED).body(service.issue(request.code(), request.totalCents(), receiver));
    }

    /**
     * Downloads the PDF or the XML of an invoice the portal stamped.
     *
     * @param kind {@code pdf} or {@code xml}
     * @param link the signed link the portal handed out
     * @return the file as an attachment
     */
    @GetMapping("/public/self-invoice/files/{kind}")
    ResponseEntity<byte[]> download(@PathVariable String kind, @RequestParam String link) {
        FileKind fileKind = switch (kind.toLowerCase(Locale.ROOT)) {
            case "pdf" -> FileKind.PDF;
            case "xml" -> FileKind.XML;
            default -> throw new InvalidLinkException();
        };
        InvoiceFile file = service.download(link, fileKind);
        return noStore(HttpStatus.OK)
                .contentType(MediaType.parseMediaType(file.contentType()))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment().filename(file.fileName()).build().toString())
                .body(file.bytes());
    }

    private void redeem(String challenge, String solution) {
        if (!proofOfWork.redeem(challenge, solution)) {
            throw new ChallengeFailedException();
        }
    }

    private static ResponseEntity.BodyBuilder noStore(HttpStatus status) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore());
    }

    @ExceptionHandler(ChallengeFailedException.class)
    ProblemDetail challengeFailed(ChallengeFailedException failed) {
        return problem(HttpStatus.FORBIDDEN, "challenge_failed", "The bot check failed or expired. Try again.");
    }

    @ExceptionHandler(TicketNotFoundException.class)
    ProblemDetail notFound(TicketNotFoundException notFound) {
        return problem(HttpStatus.NOT_FOUND, "ticket_not_found",
                "No ticket has that code and total. A sale of a few minutes ago may not have arrived yet.");
    }

    @ExceptionHandler({TooManyAttemptsException.class, TooManyRequestsException.class})
    ProblemDetail tooMany(RuntimeException tooMany) {
        return problem(HttpStatus.TOO_MANY_REQUESTS, "too_many_attempts", "Too many attempts. Try again later.");
    }

    @ExceptionHandler(NotSelfInvoiceableException.class)
    ProblemDetail notInvoiceable(NotSelfInvoiceableException refused) {
        HttpStatus status = refused.state() == SelfInvoiceTicket.State.ALREADY_INVOICED ? HttpStatus.CONFLICT
                : HttpStatus.UNPROCESSABLE_CONTENT;
        return problem(status, refused.state().name().toLowerCase(Locale.ROOT), "The portal cannot invoice this ticket.");
    }

    @ExceptionHandler(InvoiceInProgressException.class)
    ProblemDetail inProgress(InvoiceInProgressException busy) {
        return problem(HttpStatus.CONFLICT, "in_progress", "This ticket is being invoiced right now. Try again in a minute.");
    }

    @ExceptionHandler(InvalidLinkException.class)
    ProblemDetail invalidLink(InvalidLinkException invalid) {
        return problem(HttpStatus.NOT_FOUND, "invalid_link", "The download link is not valid or expired.");
    }

    @ExceptionHandler(InvalidFiscalDataException.class)
    ProblemDetail invalidFiscalData(InvalidFiscalDataException invalid) {
        ProblemDetail problem = problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_fiscal_data",
                "The fiscal data is not valid. Nothing was sent to the SAT.");
        problem.setProperty("errors", invalid.errors());
        return problem;
    }

    /** The provider's refusal goes back: it is about the data this same caller typed. */
    @ExceptionHandler(InvoiceNotIssuedException.class)
    ProblemDetail notIssued(InvoiceNotIssuedException failure) {
        ProblemDetail problem = switch (failure.reason()) {
            case PROVIDER_REJECTED -> problem(HttpStatus.UNPROCESSABLE_CONTENT, "provider_rejected",
                    "The SAT refused the fiscal data. Check it against your tax certificate.");
            case PROVIDER_NOT_CONFIGURED -> problem(HttpStatus.SERVICE_UNAVAILABLE, "provider_not_configured",
                    "This business does not invoice online yet.");
            case OUTCOME_UNKNOWN -> problem(HttpStatus.SERVICE_UNAVAILABLE, "outcome_unknown",
                    "The invoicing service did not answer. Send the same data again in a minute.");
        };
        if (failure.providerMessage() != null) {
            problem.setProperty("providerMessage", failure.providerMessage());
        }
        return problem;
    }

    @ExceptionHandler(FacturapiException.class)
    ProblemDetail providerUnavailable(FacturapiException failure) {
        return problem(HttpStatus.SERVICE_UNAVAILABLE, "provider_unavailable",
                "The invoicing service did not answer. Try again in a minute.");
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    /**
     * Body of {@code POST /public/self-invoice/lookup}.
     *
     * @param code the code printed on the ticket
     * @param totalCents the total of the ticket
     * @param challenge the challenge handed out
     * @param solution the nonce that solves it
     */
    record LookupRequest(String code, long totalCents, String challenge, String solution) {
    }

    /**
     * Body of {@code POST /public/self-invoice}. Its {@code toString} hides the fiscal data.
     *
     * @param code the code printed on the ticket
     * @param totalCents the total of the ticket
     * @param challenge the challenge handed out
     * @param solution the nonce that solves it
     * @param privacyNoticeAccepted whether the buyer accepted the privacy notice
     * @param receiver the buyer's fiscal data
     */
    record IssueRequest(String code, long totalCents, String challenge, String solution, Boolean privacyNoticeAccepted,
            InvoiceController.ReceiverRequest receiver) {

        @Override
        public String toString() {
            return "IssueRequest[redacted]";
        }
    }
}
