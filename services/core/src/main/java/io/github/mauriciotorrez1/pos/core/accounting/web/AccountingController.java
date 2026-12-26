package io.github.mauriciotorrez1.pos.core.accounting.web;

import io.github.mauriciotorrez1.pos.core.accounting.AccountingConflictException;
import io.github.mauriciotorrez1.pos.core.accounting.AccountingExports;
import io.github.mauriciotorrez1.pos.core.accounting.AccountingNotFoundException;
import io.github.mauriciotorrez1.pos.core.accounting.AccountingReports;
import io.github.mauriciotorrez1.pos.core.accounting.AccountingRequestException;
import io.github.mauriciotorrez1.pos.core.accounting.AccountingSettings;
import io.github.mauriciotorrez1.pos.core.accounting.ChartOfAccounts;
import io.github.mauriciotorrez1.pos.core.accounting.IncomeStatement;
import io.github.mauriciotorrez1.pos.core.accounting.Journal;
import io.github.mauriciotorrez1.pos.core.accounting.JournalEntry;
import io.github.mauriciotorrez1.pos.core.accounting.JournalGenerator;
import io.github.mauriciotorrez1.pos.core.accounting.LedgerAccount;
import io.github.mauriciotorrez1.pos.core.accounting.ManualEntryRequest;
import io.github.mauriciotorrez1.pos.core.accounting.SatCode;
import io.github.mauriciotorrez1.pos.core.accounting.SatGroupingCodes;
import io.github.mauriciotorrez1.pos.core.accounting.TrialBalance;
import io.github.mauriciotorrez1.pos.core.accounting.VatSummary;
import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * {@code /accounting}: the books of the business (F5-12 to F5-14, ADR 0150). Only the owner reads and posts them
 * ({@code accounting.manage}), because they are the numbers of the whole business.
 */
@RestController
class AccountingController {

    /** The longest range a report or export covers, so one request never reads years of journal. */
    private static final long MAX_RANGE_DAYS = 366;
    private static final MediaType CSV = new MediaType("text", "csv", StandardCharsets.UTF_8);
    private static final MediaType XML = new MediaType("application", "xml", StandardCharsets.UTF_8);

    private final ChartOfAccounts chart;
    private final SatGroupingCodes satCodes;
    private final Journal journal;
    private final JournalGenerator generator;
    private final AccountingReports reports;
    private final AccountingSettings settings;
    private final AccountingExports exports;
    private final UserDirectory directory;

    AccountingController(ChartOfAccounts chart, SatGroupingCodes satCodes, Journal journal, JournalGenerator generator,
                         AccountingReports reports, AccountingSettings settings, AccountingExports exports, UserDirectory directory) {
        this.chart = chart;
        this.satCodes = satCodes;
        this.journal = journal;
        this.generator = generator;
        this.reports = reports;
        this.settings = settings;
        this.exports = exports;
        this.directory = directory;
    }

    /**
     * Lists the chart of accounts, seeding the accounts of the automatic entries the first time.
     *
     * @return every account
     */
    @GetMapping("/accounting/accounts")
    List<LedgerAccount> accounts() {
        return chart.list();
    }

    /**
     * Adds an account.
     *
     * @param request number, name and grouping code
     * @param jwt     the token of the owner
     * @return the new account, with status 201
     */
    @PostMapping(path = "/accounting/accounts", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<LedgerAccount> createAccount(@RequestBody AccountRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new AccountingRequestException("The body must hold number, name and satCode.");
        }
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(chart.create(request.number(), request.name(), request.satCode(), actor(jwt).id()));
    }

    /**
     * Renames an account or turns it on or off.
     *
     * @param id      the account
     * @param request name and active
     * @param jwt     the token of the owner
     * @return the account
     */
    @PutMapping(path = "/accounting/accounts/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    LedgerAccount changeAccount(@PathVariable UUID id, @RequestBody AccountChange request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null || request.active() == null) {
            throw new AccountingRequestException("The body must hold name and active.");
        }
        return chart.update(id, request.name(), request.active(), actor(jwt).id());
    }

    /**
     * Lists the SAT grouping codes, for the account picker.
     *
     * @return levels 1 and 2 of Anexo 24
     */
    @GetMapping("/accounting/sat-codes")
    List<SatCode> satCodes() {
        return satCodes.all();
    }

    /**
     * Lists the entries of a range of days with their lines.
     *
     * @param from the first day, ISO 8601
     * @param to   the last day, included
     * @return the entries, oldest first
     */
    @GetMapping("/accounting/entries")
    List<JournalEntry> entries(@RequestParam String from, @RequestParam String to) {
        Range range = range(from, to);
        return journal.list(range.from(), range.to());
    }

    /**
     * Reads one entry.
     *
     * @param id the entry
     * @return the entry
     */
    @GetMapping("/accounting/entries/{id}")
    JournalEntry entry(@PathVariable UUID id) {
        return journal.find(id);
    }

    /**
     * Records an entry typed by the owner.
     *
     * @param request the entry
     * @param jwt     the token of the owner
     * @return the stored entry, with status 201
     */
    @PostMapping(path = "/accounting/entries", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<JournalEntry> recordEntry(@RequestBody ManualEntryRequest request, @AuthenticationPrincipal Jwt jwt) {
        return ResponseEntity.status(HttpStatus.CREATED).body(journal.recordManual(request, actor(jwt).id()));
    }

    /**
     * Reverses an entry with another one dated today.
     *
     * @param id      the entry
     * @param request the reason
     * @param jwt     the token of the owner
     * @return the reversal, with status 201
     */
    @PostMapping("/accounting/entries/{id}/reverse")
    ResponseEntity<JournalEntry> reverse(@PathVariable UUID id, @RequestBody(required = false) ReverseRequest request,
                                         @AuthenticationPrincipal Jwt jwt) {
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(journal.reverse(id, request == null ? null : request.reason(), actor(jwt).id()));
    }

    /**
     * Generates the automatic entries that are missing now, instead of waiting for the next round.
     *
     * @return how many were stored and how many origins failed
     */
    @PostMapping("/accounting/entries/generate")
    JournalGenerator.Result generate() {
        return generator.generatePending();
    }

    /**
     * Builds the trial balance of a range of days.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the trial balance
     */
    @GetMapping("/accounting/trial-balance")
    TrialBalance trialBalance(@RequestParam String from, @RequestParam String to) {
        Range range = range(from, to);
        return reports.trialBalance(range.from(), range.to());
    }

    /**
     * Builds the accounting income statement of a range of days.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the statement
     */
    @GetMapping("/accounting/income-statement")
    IncomeStatement incomeStatement(@RequestParam String from, @RequestParam String to) {
        Range range = range(from, to);
        return reports.incomeStatement(range.from(), range.to());
    }

    /**
     * Builds the VAT summary of a range of days.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the summary
     */
    @GetMapping("/accounting/vat-summary")
    VatSummary vatSummary(@RequestParam String from, @RequestParam String to) {
        Range range = range(from, to);
        return reports.vatSummary(range.from(), range.to());
    }

    /**
     * Reads the accounting settings.
     *
     * @return the RFC, possibly {@code null}
     */
    @GetMapping("/accounting/settings")
    Map<String, String> readSettings() {
        return settingsBody(settings.rfc());
    }

    /**
     * Stores the accounting settings.
     *
     * @param request the RFC
     * @param jwt     the token of the owner
     * @return the settings now stored
     */
    @PutMapping(path = "/accounting/settings", consumes = MediaType.APPLICATION_JSON_VALUE)
    Map<String, String> changeSettings(@RequestBody SettingsRequest request, @AuthenticationPrincipal Jwt jwt) {
        return settingsBody(settings.changeRfc(request == null ? null : request.rfc(), actor(jwt).id()));
    }

    /**
     * Downloads the lines of the entries of a range of days as CSV.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the file
     */
    @GetMapping("/accounting/export/entries.csv")
    ResponseEntity<String> entriesCsv(@RequestParam String from, @RequestParam String to) {
        Range range = range(from, to);
        return file(exports.entriesCsv(range.from(), range.to()), CSV, "polizas_" + range.from() + "_" + range.to() + ".csv");
    }

    /**
     * Downloads the trial balance of a range of days as CSV.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the file
     */
    @GetMapping("/accounting/export/trial-balance.csv")
    ResponseEntity<String> trialBalanceCsv(@RequestParam String from, @RequestParam String to) {
        Range range = range(from, to);
        return file(exports.trialBalanceCsv(range.from(), range.to()), CSV, "balanza_" + range.from() + "_" + range.to() + ".csv");
    }

    /**
     * Downloads the VAT summary of a range of days as CSV.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the file
     */
    @GetMapping("/accounting/export/vat-summary.csv")
    ResponseEntity<String> vatSummaryCsv(@RequestParam String from, @RequestParam String to) {
        Range range = range(from, to);
        return file(exports.vatSummaryCsv(range.from(), range.to()), CSV, "iva_" + range.from() + "_" + range.to() + ".csv");
    }

    /**
     * Downloads the chart of accounts as the SAT XML.
     *
     * @param month the month, {@code YYYY-MM}
     * @return the file
     */
    @GetMapping("/accounting/export/catalog.xml")
    ResponseEntity<String> catalogXml(@RequestParam String month) {
        YearMonth period = month(month);
        return file(exports.catalogXml(period), XML, "catalogo_" + period + ".xml");
    }

    /**
     * Downloads the trial balance of a month as the SAT XML.
     *
     * @param month      the month, {@code YYYY-MM}
     * @param kind       {@code N} (normal, the default) or {@code C} (complementary)
     * @param modifiedOn the day the accounting changed, for a complementary one
     * @return the file
     */
    @GetMapping("/accounting/export/trial-balance.xml")
    ResponseEntity<String> trialBalanceXml(@RequestParam String month, @RequestParam(defaultValue = "N") String kind,
                                           @RequestParam(required = false) String modifiedOn) {
        YearMonth period = month(month);
        LocalDate modified = modifiedOn == null || modifiedOn.isBlank() ? null : day(modifiedOn, "modifiedOn");
        return file(exports.trialBalanceXml(period, kind, modified), XML, "balanza_" + period + "_" + kind + ".xml");
    }

    private AppUser actor(Jwt jwt) {
        return directory.findActiveBySubject(jwt.getSubject()).orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN));
    }

    private static Map<String, String> settingsBody(String rfc) {
        return rfc == null ? Map.of() : Map.of("rfc", rfc);
    }

    private static ResponseEntity<String> file(String body, MediaType type, String name) {
        return ResponseEntity.ok().contentType(type)
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + name + "\"")
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(body);
    }

    private static Range range(String from, String to) {
        LocalDate first = day(from, "from");
        LocalDate last = day(to, "to");
        if (last.isBefore(first)) {
            throw new AccountingRequestException("to cannot be before from.");
        }
        if (ChronoUnit.DAYS.between(first, last) >= MAX_RANGE_DAYS) {
            throw new AccountingRequestException("A range covers at most " + MAX_RANGE_DAYS + " days.");
        }
        return new Range(first, last);
    }

    private static LocalDate day(String text, String field) {
        try {
            return LocalDate.parse(text);
        } catch (DateTimeParseException | NullPointerException invalid) {
            throw new AccountingRequestException(field + " must be a day such as 2026-12-31.");
        }
    }

    private static YearMonth month(String text) {
        try {
            return YearMonth.parse(text);
        } catch (DateTimeParseException | NullPointerException invalid) {
            throw new AccountingRequestException("month must be such as 2026-12.");
        }
    }

    @ExceptionHandler(AccountingNotFoundException.class)
    ProblemDetail notFound(AccountingNotFoundException missing) {
        return problem(HttpStatus.NOT_FOUND, "not_found", missing.getMessage() + ".");
    }

    @ExceptionHandler(AccountingConflictException.class)
    ProblemDetail conflict(AccountingConflictException conflict) {
        return problem(HttpStatus.CONFLICT, conflict.code(), conflict.getMessage());
    }

    @ExceptionHandler(AccountingRequestException.class)
    ProblemDetail invalid(AccountingRequestException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_request", invalid.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    private record Range(LocalDate from, LocalDate to) {
    }

    /**
     * The body that adds an account.
     *
     * @param number  the account number, such as {@code 601.01}
     * @param name    its name
     * @param satCode a level 2 grouping code
     */
    record AccountRequest(String number, String name, String satCode) {
    }

    /**
     * The body that changes an account.
     *
     * @param name   the name
     * @param active whether new entries may use it
     */
    record AccountChange(String name, Boolean active) {
    }

    /**
     * The body of a reversal.
     *
     * @param reason why, 1 to 300 characters
     */
    record ReverseRequest(String reason) {
    }

    /**
     * The body of the settings.
     *
     * @param rfc the RFC of the business, or {@code null} to clear it
     */
    record SettingsRequest(String rfc) {
    }
}
