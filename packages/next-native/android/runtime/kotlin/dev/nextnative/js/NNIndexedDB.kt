// IndexedDB's storage (src/runtime/web/idb/backend.js), the twin of ios/Runtime/JS/Web/NNWebIndexedDB.swift: one SQLite
// file per app (android.database.sqlite, framework only), opened on the first `__nnWeb.idbExec`, so an app that never
// touches `indexedDB` never opens it. The IndexedDB semantics are all JS; this runs batches: a JSON array of
// [sql, ...args] (string args bound, null allowed in writes), answered with a JSON array of each statement's rows
// (arrays of column values) or null, or {"error": message} (the batch stops at the failing statement). BEGIN /
// COMMIT / ROLLBACK map to SQLiteDatabase's transaction calls; "@reset" ends a transaction a previous JS context left
// open. WAL with synchronous=NORMAL on one connection: a committed transaction survives the app being killed.
// Any JS of the app's context can call idbExec, so it runs only the statements backend.js writes (NNIdbStatements, the
// same rule as iOS; android.database.sqlite has no authorizer or DEFENSIVE switch, so this rule is the guard: no ATTACH /
// VACUUM INTO / PRAGMA / trigger / a second statement; sec-runtime-native, review-2 #9). A null argument binds SQL NULL
// in a query too, as on iOS (it bound "" there). nn-core only.

package dev.nextnative.js

import android.content.Context
import android.database.Cursor
import android.database.CursorWindow
import android.database.sqlite.SQLiteBlobTooBigException
import android.database.sqlite.SQLiteCursor
import android.database.sqlite.SQLiteDatabase
import dev.nextnative.model.NNJSON
import java.io.File

object NNIndexedDB {
    private var db: SQLiteDatabase? = null

    /** Next Native Go switched projects: the next request opens the new project's database. */
    @Synchronized fun close() { db?.close(); db = null }

    fun exec(context: Context?, batchJSON: String): String = try {
        val batch = NNJSON.parse(batchJSON) as? List<*> ?: throw IllegalArgumentException("bad batch")
        val db = open(context)
        val out = ArrayList<Any?>(batch.size)
        for (item in batch) {
            val list = item as? List<*> ?: throw IllegalArgumentException("bad statement")
            val sql = list.firstOrNull() as? String ?: throw IllegalArgumentException("bad statement")
            val args = list.drop(1).map { it as? String }
            if (sql != "@reset" && !NNIdbStatements.allowed(sql)) throw IllegalArgumentException("not an IndexedDB statement: ${sql.take(40)}")
            out.add(run(db, sql, args))
        }
        NNJSONWriter.write(out)
    } catch (e: Exception) {
        NNJSONWriter.write(mapOf("error" to (e.message ?: e.toString())))
    }

    private fun open(context: Context?): SQLiteDatabase {
        db?.let { return it }
        val dir = context?.filesDir?.let(dev.nextnative.app.NNDevHooks::scoped) ?: throw IllegalStateException("no app context")
        val params = SQLiteDatabase.OpenParams.Builder()
            .addOpenFlags(SQLiteDatabase.CREATE_IF_NECESSARY)
            .setJournalMode("WAL")
            .setSynchronousMode("NORMAL")
            .build()
        return SQLiteDatabase.openDatabase(File(dir, "nn-indexeddb.sqlite"), params).also { db = it }
    }

    private fun run(db: SQLiteDatabase, sql: String, args: List<String?>): Any? {
        when (sql) {
            "@reset" -> { while (db.inTransaction()) db.endTransaction(); return null }
            "BEGIN" -> { db.beginTransaction(); return null }
            "COMMIT" -> { db.setTransactionSuccessful(); db.endTransaction(); return null }
            "ROLLBACK" -> { db.endTransaction(); return null }
        }
        if (!sql.startsWith("SELECT")) {
            db.execSQL(sql, args.toTypedArray<Any?>())
            return null
        }
        return try {
            rows(query(db, sql, args), null)
        } catch (e: SQLiteBlobTooBigException) { // a record bigger than the default 2 MB cursor window
            rows(query(db, sql, args), CursorWindow(null, 256L shl 20))
        }
    }

    /** rawQuery with each argument bound as itself: a null as SQL NULL (rawQuery's String[] cannot hold one). */
    private fun query(db: SQLiteDatabase, sql: String, args: List<String?>): Cursor =
        db.rawQueryWithFactory({ _, driver, table, query ->
            args.forEachIndexed { i, a -> if (a == null) query.bindNull(i + 1) else query.bindString(i + 1, a) }
            SQLiteCursor(driver, table, query)
        }, sql, null, "")

    private fun rows(cursor: Cursor, window: CursorWindow?): List<List<Any?>> = cursor.use { c ->
        if (window != null) (c as? SQLiteCursor)?.window = window
        val out = ArrayList<List<Any?>>(c.count)
        val n = c.columnCount
        while (c.moveToNext()) {
            val row = ArrayList<Any?>(n)
            for (i in 0 until n) {
                row.add(when (c.getType(i)) {
                    Cursor.FIELD_TYPE_INTEGER -> c.getLong(i)
                    Cursor.FIELD_TYPE_FLOAT -> c.getDouble(i)
                    Cursor.FIELD_TYPE_NULL -> null
                    else -> c.getString(i)
                })
            }
            out.add(row)
        }
        out
    }
}
