package io.github.mauriciotorrez1.pos.core.traceability.web;

import io.github.mauriciotorrez1.pos.core.traceability.PrescriptionReport;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code GET /reports/controlled-sales}: the sales with a medical prescription, only for the owner
 * ({@code controlled.sale.view}), because it carries the data of the doctors (F4-21, ADR 0157).
 */
@RestController
class PrescriptionReportController {

    private final PrescriptionReport report;

    PrescriptionReportController(PrescriptionReport report) {
        this.report = report;
    }

    /**
     * Lists the lines sold with a prescription over a range of business days.
     *
     * @param from the first day, {@code YYYY-MM-DD}
     * @param to   the last day, {@code YYYY-MM-DD}
     * @return up to 5000 lines, newest first
     */
    @GetMapping("/reports/controlled-sales")
    List<PrescriptionReport.Line> controlledSales(@RequestParam String from, @RequestParam String to) {
        return report.between(day(from, "from"), day(to, "to"));
    }

    private static LocalDate day(String text, String name) {
        try {
            return LocalDate.parse(text);
        } catch (DateTimeParseException notADay) {
            throw new IllegalArgumentException(name + " must be a day as YYYY-MM-DD");
        }
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ProblemDetail invalid(IllegalArgumentException invalid) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.UNPROCESSABLE_CONTENT, invalid.getMessage());
        problem.setProperty("code", "invalid_request");
        return problem;
    }
}
