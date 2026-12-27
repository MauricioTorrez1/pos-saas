package io.github.mauriciotorrez1.pos.core.dining.web;

import io.github.mauriciotorrez1.pos.core.dining.BusinessModules;
import io.github.mauriciotorrez1.pos.core.dining.DiningSetup;
import io.github.mauriciotorrez1.pos.core.dining.DiningLayout;
import io.github.mauriciotorrez1.pos.core.dining.InvalidDiningException;
import io.github.mauriciotorrez1.pos.core.dining.UnknownDiningEntityException;
import io.github.mauriciotorrez1.pos.core.identity.DeviceIdentity;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.security.core.Authentication;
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
 * The modules of the business, the map of tables and the kitchen stations (F4-19, F4-21, ADR 0158). The owner and the
 * manager read them ({@code report.view}); only the owner changes them ({@code module.manage}). A register reads its
 * setup whole from {@code GET /sync/business-setup} with its device credential.
 */
@RestController
class DiningController {

    private final BusinessModules modules;
    private final DiningLayout layout;
    private final DiningSetup setup;
    private final UserDirectory directory;

    DiningController(BusinessModules modules, DiningLayout layout, DiningSetup setup, UserDirectory directory) {
        this.modules = modules;
        this.layout = layout;
        this.setup = setup;
        this.directory = directory;
    }

    /**
     * Says which modules are on.
     *
     * @return {@code dining} and {@code pharmacy}, each true or false
     */
    @GetMapping("/business/modules")
    Map<String, Boolean> modules() {
        return modules.list();
    }

    /**
     * Says which modules the plan of the business lets the owner turn on (ADR 0160).
     *
     * @return the plan and {@code dining} and {@code pharmacy}, each true when the plan includes it
     */
    @GetMapping("/business/modules/available")
    AvailabilityResponse availableModules() {
        BusinessModules.Availability found = modules.availability();
        return new AvailabilityResponse(found.plan().code(), found.plan().displayName(), found.available());
    }

    /**
     * Turns a module on or off.
     *
     * @param module  {@code dining} or {@code pharmacy}
     * @param request whether it is on
     * @param jwt     the token of the owner
     * @return every module
     */
    @PutMapping(path = "/business/modules/{module}", consumes = MediaType.APPLICATION_JSON_VALUE)
    Map<String, Boolean> setModule(@PathVariable String module, @RequestBody ModuleRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null || request.enabled() == null) {
            throw new InvalidDiningException("the body must say whether the module is enabled");
        }
        return modules.set(actor(jwt), module, request.enabled());
    }

    /**
     * Lists the tables of a branch.
     *
     * @param branchId the branch
     * @return its tables, active first
     */
    @GetMapping("/dining/tables")
    List<DiningLayout.TableView> tables(@RequestParam UUID branchId) {
        return layout.tables(branchId);
    }

    /**
     * Adds a table to the map of a branch.
     *
     * @param draft the table
     * @param jwt   the token of the owner
     * @return 201 with the table
     */
    @PostMapping(path = "/dining/tables", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    DiningLayout.TableView createTable(@RequestBody DiningLayout.TableDraft draft, @AuthenticationPrincipal Jwt jwt) {
        return layout.createTable(actor(jwt), draft);
    }

    /**
     * Changes a table, or turns it off.
     *
     * @param id    the table
     * @param draft the fields to change
     * @param jwt   the token of the owner
     * @return the table
     */
    @PutMapping(path = "/dining/tables/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    DiningLayout.TableView updateTable(@PathVariable UUID id, @RequestBody DiningLayout.TableDraft draft, @AuthenticationPrincipal Jwt jwt) {
        return layout.updateTable(actor(jwt), id, draft);
    }

    /**
     * Lists the kitchen stations with their products.
     *
     * @return the stations, active first
     */
    @GetMapping("/dining/stations")
    List<DiningLayout.StationView> stations() {
        return layout.stations();
    }

    /**
     * Adds a kitchen station.
     *
     * @param request its name
     * @param jwt     the token of the owner
     * @return 201 with the station
     */
    @PostMapping(path = "/dining/stations", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    DiningLayout.StationView createStation(@RequestBody StationRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new InvalidDiningException("the body must hold the name");
        }
        return layout.createStation(actor(jwt), request.name());
    }

    /**
     * Renames a station, turns it off, or sets its products.
     *
     * @param id      the station
     * @param request the fields to change
     * @param jwt     the token of the owner
     * @return the station
     */
    @PutMapping(path = "/dining/stations/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    DiningLayout.StationView updateStation(@PathVariable UUID id, @RequestBody StationRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new InvalidDiningException("the body must hold the fields to change");
        }
        return layout.updateStation(actor(jwt), id, request.name(), request.active(), request.productIds());
    }

    /**
     * The setup a register needs, as in {@code business-setup-response.schema.json}.
     *
     * @param authentication the register that authenticated with its device credential
     * @return its modules, the tables of its branch and the stations
     */
    @GetMapping(path = "/sync/business-setup", produces = MediaType.APPLICATION_JSON_VALUE)
    SetupResponse diningSetup(Authentication authentication) {
        DeviceIdentity device = (DeviceIdentity) authentication.getPrincipal();
        DiningSetup.Setup found = setup.forRegister(device.registerId());
        return new SetupResponse(new ModulesResponse(found.modules().get(BusinessModules.DINING), found.modules().get(BusinessModules.PHARMACY)),
                found.tables(), found.stations());
    }

    private UUID actor(Jwt jwt) {
        return directory.findActiveBySubject(jwt.getSubject()).orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN)).id();
    }

    @ExceptionHandler(InvalidDiningException.class)
    ProblemDetail invalid(InvalidDiningException invalid) {
        return problem(HttpStatus.UNPROCESSABLE_CONTENT, "invalid_request", invalid.getMessage());
    }

    @ExceptionHandler(UnknownDiningEntityException.class)
    ProblemDetail notFound(UnknownDiningEntityException missing) {
        return problem(HttpStatus.NOT_FOUND, "not_found", missing.getMessage());
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    /**
     * The body that turns a module on or off.
     *
     * @param enabled whether it is on
     */
    record ModuleRequest(Boolean enabled) {
    }

    /**
     * The body of a new station or of a change.
     *
     * @param name       its name
     * @param active     whether it is on; ignored by a new station
     * @param productIds the products it prepares; ignored by a new station
     */
    record StationRequest(String name, Boolean active, List<UUID> productIds) {
    }

    /**
     * The answer of {@code GET /sync/business-setup}.
     *
     * @param modules  the modules
     * @param tables   the active tables of the branch
     * @param stations the active stations
     */
    record SetupResponse(ModulesResponse modules, List<DiningSetup.Table> tables, List<DiningSetup.Station> stations) {
    }

    /**
     * The modules as the register reads them.
     *
     * @param dining   tables and kitchen tickets
     * @param pharmacy the report of sales with a prescription
     */
    record ModulesResponse(boolean dining, boolean pharmacy) {
    }

    /**
     * What {@code GET /business/modules/available} answers.
     *
     * @param plan      the code of the plan, such as {@code free}
     * @param planName  its name in Spanish, such as {@code Gratis}
     * @param available each module with whether the plan includes it
     */
    record AvailabilityResponse(String plan, String planName, Map<String, Boolean> available) {
    }
}
