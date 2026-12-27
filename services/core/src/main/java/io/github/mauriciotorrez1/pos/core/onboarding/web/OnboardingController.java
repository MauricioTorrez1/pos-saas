package io.github.mauriciotorrez1.pos.core.onboarding.web;

import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import io.github.mauriciotorrez1.pos.core.tenancy.BusinessSetup;
import io.github.mauriciotorrez1.pos.core.tenancy.BusinessSetup.SetupView;
import io.github.mauriciotorrez1.pos.core.tenancy.BusinessType;
import io.github.mauriciotorrez1.pos.core.tenancy.LimitedResource;
import io.github.mauriciotorrez1.pos.core.tenancy.Plan;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanModule;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * The setup wizard (F4-02) and the plan page (F4-03) of the owner (ADR 0156), both behind {@code business.setup}.
 */
@RestController
class OnboardingController {

    private final BusinessSetup setup;
    private final PlanLimits plans;
    private final UserDirectory directory;

    OnboardingController(BusinessSetup setup, PlanLimits plans, UserDirectory directory) {
        this.setup = setup;
        this.plans = plans;
        this.directory = directory;
    }

    /**
     * What the wizard chose for the business.
     *
     * @return the setup, or 404 when the wizard never ran
     */
    @GetMapping("/setup")
    SetupBody current() {
        return setup.current().map(SetupBody::of)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "The wizard never ran"));
    }

    /**
     * Runs the wizard: applies the defaults of a type, replacing what it wrote before. Running it twice duplicates
     * nothing.
     *
     * @param request the type, and optionally the modules and the ticket header
     * @param jwt     the token of the owner
     * @return the setup as stored
     */
    @PutMapping(path = "/setup", consumes = MediaType.APPLICATION_JSON_VALUE)
    SetupBody apply(@RequestBody SetupRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new IllegalArgumentException("The body must hold the business type");
        }
        BusinessType type = BusinessType.fromCode(request.businessType())
                .orElseThrow(() -> new IllegalArgumentException("businessType must be hardware, ice_cream or other"));
        Set<PlanModule> modules = request.modules() == null ? null : request.modules().stream()
                .map(key -> PlanModule.fromKey(key).orElseThrow(() -> new IllegalArgumentException("Unknown module " + key)))
                .collect(Collectors.toCollection(() -> EnumSet.noneOf(PlanModule.class)));
        return SetupBody.of(setup.apply(actor(jwt), type, modules, request.ticketHeader()));
    }

    /**
     * The plan of the business, what it uses of each limit, the modules it has on and every plan to compare.
     *
     * @return the plan page
     */
    @GetMapping("/plan")
    PlanBody plan() {
        PlanLimits.Usage usage = plans.usage();
        Set<PlanModule> effective = setup.current().map(SetupView::effectiveModules).orElse(usage.plan().modules());
        Map<String, UsageBody> byResource = new LinkedHashMap<>();
        for (LimitedResource resource : LimitedResource.values()) {
            var limit = usage.plan().limitOf(resource);
            byResource.put(resource.key(), new UsageBody(usage.usage().get(resource),
                    limit.isPresent() ? limit.getAsInt() : null, usage.exceeds(resource)));
        }
        return new PlanBody(usage.plan().code(), usage.plan().displayName(), byResource, keys(effective),
                Arrays.stream(Plan.values()).filter(plan -> plan != Plan.INTERNAL).map(CatalogEntry::of).toList());
    }

    private UUID actor(Jwt jwt) {
        return directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN)).id();
    }

    private static List<String> keys(Set<PlanModule> modules) {
        return modules.stream().sorted().map(PlanModule::key).toList();
    }

    @ExceptionHandler(IllegalArgumentException.class)
    ProblemDetail invalid(IllegalArgumentException invalid) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, invalid.getMessage());
        problem.setProperty("code", "invalid_request");
        return problem;
    }

    /**
     * Body of {@code PUT /setup}.
     *
     * @param businessType {@code hardware}, {@code ice_cream} or {@code other}
     * @param modules      module keys, or {@code null} for those of the type
     * @param ticketHeader the ticket header, or {@code null} for one made from the name of the business
     */
    record SetupRequest(String businessType, List<String> modules, String ticketHeader) {
    }

    /** What {@code /setup} answers. */
    record SetupBody(String businessType, List<String> modules, List<String> effectiveModules, List<String> units,
                     List<String> categories, int taxRateBp, boolean pricesIncludeTax, String ticketHeader,
                     Map<String, String> shortcuts, int revision, String appliedAt) {

        static SetupBody of(SetupView view) {
            return new SetupBody(view.businessType().code(), keys(view.modules()), keys(view.effectiveModules()),
                    view.units(), view.categories(), view.taxRateBp(), view.pricesIncludeTax(), view.ticketHeader(),
                    view.shortcuts(), view.revision(), view.appliedAt().toString());
        }
    }

    /** How much of a resource the business uses; {@code limit} is null when the plan has none. */
    record UsageBody(long used, Integer limit, boolean exceeded) {
    }

    /** A plan of the catalog, to compare. */
    record CatalogEntry(String code, String name, Map<String, Integer> limits, List<String> modules) {

        static CatalogEntry of(Plan plan) {
            Map<String, Integer> limits = new LinkedHashMap<>();
            for (LimitedResource resource : LimitedResource.values()) {
                var limit = plan.limitOf(resource);
                limits.put(resource.key(), limit.isPresent() ? limit.getAsInt() : null);
            }
            return new CatalogEntry(plan.code(), plan.displayName(), limits, keys(plan.modules()));
        }
    }

    /** What {@code GET /plan} answers. */
    record PlanBody(String plan, String name, Map<String, UsageBody> usage, List<String> modules, List<CatalogEntry> catalog) {
    }
}
