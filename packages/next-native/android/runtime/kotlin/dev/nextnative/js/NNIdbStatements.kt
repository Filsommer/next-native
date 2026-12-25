// The statements `__nnWeb.idbExec` runs (js/NNIndexedDB.kt; iOS: NNWebIndexedDB.allowed, the same rule): those
// src/runtime/web/idb/backend.js writes. No android.*: run.sh's JVM harness tests it (tests/kotlin/IdbStatementsTests.kt)
// over src/compiler/test-fixtures/idb-statements.json, as the JSC test does the iOS twin.

package dev.nextnative.js

object NNIdbStatements {
    private val statement = Regex("^(?:(?:SELECT|INSERT|DELETE) |CREATE (?:TABLE|INDEX) IF NOT EXISTS idb_[a-z_]+[ (]|(?:BEGIN|COMMIT|ROLLBACK)$)")

    /** SELECT / INSERT / DELETE, backend.js' own tables and index, a transaction's BEGIN / COMMIT / ROLLBACK; one
     *  statement (no `;`: every value is a bound argument). Not: ATTACH / DETACH, VACUUM, PRAGMA, WITH, UPDATE, DROP,
     *  triggers, views, another table. */
    fun allowed(sql: String): Boolean = ';' !in sql && statement.containsMatchIn(sql)
}
