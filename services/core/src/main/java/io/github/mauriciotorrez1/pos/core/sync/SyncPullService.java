package io.github.mauriciotorrez1.pos.core.sync;

import io.github.mauriciotorrez1.pos.core.sync.SyncChangeFeed.Change;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Serves one page of the change feed to a register (RF-023, ADR 0048). The business is the one of the
 * transaction context, which the filter takes from the token, so nothing in the request can name another.
 */
@Service
class SyncPullService {

    static final int DEFAULT_LIMIT = 200;
    static final int MAX_LIMIT = 500;
    static final String START = "0";

    private static final Pattern CURSOR = Pattern.compile("^(0|[1-9][0-9]{0,15})$");

    private final SyncChangeFeed feed;
    private final TransactionTemplate transaction;
    private final JdbcTemplate jdbc;

    SyncPullService(SyncChangeFeed feed, TransactionTemplate transaction, JdbcTemplate jdbc) {
        this.feed = feed;
        this.transaction = transaction;
        this.jdbc = jdbc;
    }

    /**
     * One page of changes.
     *
     * @param changes    the changes, in ascending order
     * @param nextCursor what the register must send next; equal to the cursor it sent when there was nothing new
     * @param hasMore    whether more changes were waiting when the page was read
     */
    record Page(List<Change> changes, String nextCursor, boolean hasMore) {
    }

    /**
     * Reads the page that follows a cursor.
     *
     * @param cursor the cursor the register stored, or {@code null} to start from the beginning
     * @param limit  the page size, or {@code null} for the default
     * @return the page
     * @throws InvalidBatchException if the cursor or the limit is not valid
     * @throws CursorAheadException  if the cursor is beyond the last change of the business
     */
    Page pull(String cursor, Integer limit) {
        long after = parseCursor(cursor);
        int size = limit == null ? DEFAULT_LIMIT : limit;
        if (size < 1 || size > MAX_LIMIT) {
            throw new InvalidBatchException("limit must be between 1 and " + MAX_LIMIT);
        }
        return transaction.execute(status -> {
            List<Change> read = feed.after(after, size + 1);
            if (read.isEmpty()) {
                long head = feed.head();
                if (after > head) {
                    throw new CursorAheadException(after, head);
                }
                return new Page(List.of(), String.valueOf(after), false);
            }
            boolean hasMore = read.size() > size;
            List<Change> changes = hasMore ? read.subList(0, size) : read;
            return new Page(changes, String.valueOf(changes.getLast().seq()), hasMore);
        });
    }

    /**
     * A branch of the business, as the branch feed lists it.
     *
     * @param id   the branch
     * @param code its code, which never changes
     * @param name its display name
     */
    record BranchEntry(UUID id, String code, String name) {
    }

    /**
     * One page of the branch feed, with the branch of the register and every branch of the business (ADR 0151).
     *
     * @param branch   the branch of the register that asked
     * @param branches every branch of the business, by code
     * @param page     the changes of the page and the cursor to send next
     */
    record BranchPage(BranchEntry branch, List<BranchEntry> branches, Page page) {
    }

    /**
     * Reads the page of the branch feed that follows a cursor, for the branch of a register.
     *
     * @param registerId the register of the device credential
     * @param cursor     the cursor of the branch feed the register stored, or {@code null} to start
     * @param limit      the page size, or {@code null} for the default
     * @return the page with the directory of branches
     * @throws InvalidBatchException if the cursor or the limit is not valid
     * @throws CursorAheadException  if the cursor is beyond the last change of the business
     */
    BranchPage pullBranch(UUID registerId, String cursor, Integer limit) {
        long after = parseCursor(cursor);
        int size = limit == null ? DEFAULT_LIMIT : limit;
        if (size < 1 || size > MAX_LIMIT) {
            throw new InvalidBatchException("limit must be between 1 and " + MAX_LIMIT);
        }
        return transaction.execute(status -> {
            BranchEntry branch = jdbc.queryForObject("""
                    SELECT b.id, b.code, b.name FROM register r JOIN branch b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id
                    WHERE r.id = ?
                    """, (rs, row) -> entry(rs), registerId);
            List<BranchEntry> branches = jdbc.query("SELECT id, code, name FROM branch ORDER BY code", (rs, row) -> entry(rs));
            List<Change> read = feed.afterInBranch(branch.id(), after, size + 1);
            if (read.isEmpty()) {
                long head = feed.head();
                if (after > head) {
                    throw new CursorAheadException(after, head);
                }
                return new BranchPage(branch, branches, new Page(List.of(), String.valueOf(after), false));
            }
            boolean hasMore = read.size() > size;
            List<Change> changes = hasMore ? read.subList(0, size) : read;
            return new BranchPage(branch, branches, new Page(changes, String.valueOf(changes.getLast().seq()), hasMore));
        });
    }

    private static BranchEntry entry(java.sql.ResultSet rs) throws java.sql.SQLException {
        return new BranchEntry(rs.getObject("id", UUID.class), rs.getString("code"), rs.getString("name"));
    }

    private static long parseCursor(String cursor) {
        String text = cursor == null || cursor.isEmpty() ? START : cursor;
        if (!CURSOR.matcher(text).matches()) {
            throw new InvalidBatchException("cursor must be the value of nextCursor of an earlier answer, or 0");
        }
        return Long.parseLong(text);
    }
}
