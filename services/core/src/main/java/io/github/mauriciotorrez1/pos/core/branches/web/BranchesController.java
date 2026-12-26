package io.github.mauriciotorrez1.pos.core.branches.web;

import io.github.mauriciotorrez1.pos.core.branches.BranchCodeTakenException;
import io.github.mauriciotorrez1.pos.core.branches.BranchStock;
import io.github.mauriciotorrez1.pos.core.branches.BranchSummary;
import io.github.mauriciotorrez1.pos.core.branches.BranchView;
import io.github.mauriciotorrez1.pos.core.branches.Branches;
import io.github.mauriciotorrez1.pos.core.branches.InvalidBranchException;
import io.github.mauriciotorrez1.pos.core.branches.TransferQueries;
import io.github.mauriciotorrez1.pos.core.branches.TransferView;
import io.github.mauriciotorrez1.pos.core.branches.UnknownBranchException;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /branches} and {@code /transfers}: the branches of the business with their registers, the stock, sales and cuts
 * of each one and of the whole business, and the transfers between them (F4-05, F4-06, ADR 0150). The owner and the
 * manager read them ({@code report.view}); only the owner creates or renames a branch ({@code branch.manage}).
 */
@RestController
class BranchesController {

    private final Branches branches;
    private final BranchStock stock;
    private final BranchSummary summary;
    private final TransferQueries transfers;
    private final UserDirectory directory;

    BranchesController(Branches branches, BranchStock stock, BranchSummary summary, TransferQueries transfers, UserDirectory directory) {
        this.branches = branches;
        this.stock = stock;
        this.summary = summary;
        this.transfers = transfers;
        this.directory = directory;
    }

    /**
     * Lists the branches with their registers, the main one first.
     *
     * @return the branches
     */
    @GetMapping("/branches")
    List<BranchView> list() {
        return branches.list();
    }

    /**
     * Creates a branch.
     *
     * @param request its code and name
     * @param jwt     the token of the owner
     * @return 201 with the new branch
     */
    @PostMapping(path = "/branches", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    BranchView create(@RequestBody BranchRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new InvalidBranchException("The body must hold the code and the name");
        }
        return branches.create(actor(jwt), request.code(), request.name());
    }

    /**
     * Renames a branch; its code stays.
     *
     * @param id      the branch
     * @param request its new name
     * @param jwt     the token of the owner
     * @return the renamed branch
     */
    @PutMapping(path = "/branches/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    BranchView rename(@PathVariable UUID id, @RequestBody BranchRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new InvalidBranchException("The body must hold the name");
        }
        return branches.rename(actor(jwt), id, request.name());
    }

    /**
     * The stock of each product in each branch, in transit and in the whole business.
     *
     * @param query a part of the product name, optional
     * @return up to 500 products
     */
    @GetMapping("/branches/stock")
    List<BranchStock.ProductStock> stock(@RequestParam(required = false) String query) {
        if (query != null && query.length() > 100) {
            throw new InvalidBranchException("query must have at most 100 characters");
        }
        return stock.list(query);
    }

    /**
     * The sales, returns and cuts of each branch and of the business over a range of business days.
     *
     * @param from the first day, {@code YYYY-MM-DD}
     * @param to   the last day, {@code YYYY-MM-DD}
     * @return the summary
     */
    @GetMapping("/branches/summary")
    BranchSummary.Summary summary(@RequestParam String from, @RequestParam String to) {
        return summary.between(day(from, "from"), day(to, "to"));
    }

    /**
     * Lists the transfers, newest first.
     *
     * @param status   {@code sent}, {@code received} or {@code received_with_differences}; absent for all
     * @param branchId a branch the transfer leaves or reaches; absent for all
     * @return up to 200 transfers
     */
    @GetMapping("/transfers")
    List<TransferView> listTransfers(@RequestParam(required = false) String status, @RequestParam(required = false) UUID branchId) {
        return transfers.list(status, branchId);
    }

    /**
     * Reads one transfer with its lines, lots, serials and what arrived.
     *
     * @param id the transfer
     * @return the transfer
     */
    @GetMapping("/transfers/{id}")
    TransferView readTransfer(@PathVariable UUID id) {
        return transfers.find(id).orElseThrow(() -> new UnknownBranchException("transfer", id));
    }

    private UUID actor(Jwt jwt) {
        return directory.findActiveBySubject(jwt.getSubject()).orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN)).id();
    }

    private static LocalDate day(String text, String name) {
        try {
            return LocalDate.parse(text);
        } catch (DateTimeParseException notADay) {
            throw new InvalidBranchException(name + " must be a day as YYYY-MM-DD");
        }
    }

    @ExceptionHandler(InvalidBranchException.class)
    ProblemDetail invalid(InvalidBranchException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_request", invalid.getMessage());
    }

    @ExceptionHandler(BranchCodeTakenException.class)
    ProblemDetail taken(BranchCodeTakenException taken) {
        return problem(HttpStatus.CONFLICT, "code_taken", taken.getMessage());
    }

    @ExceptionHandler(UnknownBranchException.class)
    ProblemDetail notFound(UnknownBranchException missing) {
        return problem(HttpStatus.NOT_FOUND, "not_found", missing.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    /**
     * The body of a new branch or of a rename.
     *
     * @param code its code; ignored by a rename
     * @param name its name
     */
    record BranchRequest(String code, String name) {
    }
}
