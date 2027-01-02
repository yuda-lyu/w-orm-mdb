# w-orm-mdb
An operator for access mdb database in nodejs.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-orm-mdb.svg?style=flat)](https://npmjs.org/package/w-orm-mdb) 
[![license](https://img.shields.io/npm/l/w-orm-mdb.svg?style=flat)](https://npmjs.org/package/w-orm-mdb) 
[![npm download](https://img.shields.io/npm/dt/w-orm-mdb.svg)](https://npmjs.org/package/w-orm-mdb) 
[![npm download](https://img.shields.io/npm/dm/w-orm-mdb.svg)](https://npmjs.org/package/w-orm-mdb) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-orm-mdb.svg)](https://www.jsdelivr.com/package/npm/w-orm-mdb)

## 定位
以Access mdb檔為後端之w-orm系列資料庫操作套件(限Windows)

## 何時用 / 不適用
- 適用:於 Windows 讀寫既有之 Access `.mdb`(Jet 4.0)檔,使用系統內建引擎、免另裝 Access 資料庫引擎
- 適用:想以 w-orm 系列共用之函數存取 mdb 資料表
- 不適用:非 Windows 環境、`.accdb` 格式,或資料庫密碼不是 `username:password` 形式之加密檔(加密密碼固定由 `opt.url` 之帳密組成)
- 不適用:需跨多次呼叫之交易(每次呼叫各自開關連線,不提供 `genTransaction`),請改用 w-orm-reladb

## API 一覽
<!-- wpt:api:start files=WOrmMdb.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WOrmMdb | [opt], [opt.url], [opt.storage], [opt.useEncryption], [opt.db], [opt.cl], [opt.fdModels], [opt.modelType], [opt.logging], [opt.logDetail], [opt.funLog], [opt.pk], [opt.autoGenPk], [opt.useStable], [opt.queryTimeoutMs] | 操作Access mdb資料庫 |

<!-- wpt:api:end -->

## Installation

### Using npm(ES6 module):
```alias
npm i w-orm-mdb
```

> **Zero-install requirement:** Runs on Windows only; on other systems the package can be installed and imported, and every database operation rejects with `operating system is not windows` without downloading anything. The package operates mdb files through `connMDB.exe` (downloaded and verified on first use, see [External executable](#external-executable)), which uses the Windows built-in Jet 4.0 engine and built-in .NET Framework 4.x — no need to install AccessDatabaseEngine, Java or any SDK. Supports `.mdb` (Jet4, Access 2000-2003 format, max 2GB) including password-protected files; `.accdb` is not supported.

### External executable

The package reaches the Jet engine through one small executable, `connMDB.exe` (x86; C# source in `srcCs/`). **It is not part of the npm package**: the package contains only the manifest `bin/manifest.json`, which records the source, SHA-256 and size of the file.

| File | Purpose | Source |
|---|---|---|
| `connMDB.exe` | one-shot bridge to the Jet 4.0 engine (reads a request from a JSON file, writes the result to JSON files) | `bin/connMDB.exe` of the GitHub repository `yuda-lyu/w-orm-mdb`, pinned to the commit recorded in `bin/manifest.json` |

- **First use**: the first call that needs the engine (`select`, `insert`, `createStorage`, …) downloads the file from `https://raw.githubusercontent.com/yuda-lyu/w-orm-mdb/<commit>/bin/connMDB.exe`, checks it against the SHA-256 and size in `bin/manifest.json`, and keeps it in `<package root>/bin-cache/<sha256>/connMDB.exe`. Nothing is downloaded when the package is installed. Later calls take the file from the cache and check it again before use (once per process, again if the file changes). A file that does not match the manifest is never used and never left behind; a tampered cache file is deleted and fetched again.
- **`WOrmMdb.ensureBins()`** does the same ahead of time (for example on a build machine) and resolves to `{ 'connMDB.exe': '<absolute path>' }`. It reads the environment variables below.
- **Environment variables** (read by `ensureBins()` and by every call that uses the engine):
  - `W_BIN_CACHE=<folder>`: keep the cache in `<folder>/w-orm-mdb/<sha256>/connMDB.exe` instead of the package folder (use it when `node_modules` is read-only; several packages can share one folder).
  - `W_BIN_MIRROR=<folder or http(s) base URL>`: look in the mirror before GitHub. The layout is `<mirror>/w-orm-mdb/<sha256>/connMDB.exe`. A file from the mirror is checked against the manifest like any other, so a mirror cannot supply a different file; a file that does not match is refused and the next source is tried.
  - `W_BIN_OFFLINE=1`: never connect to GitHub; use only the cache and the mirror. When the file is missing the call rejects with `code: 'E_OFFLINE_MISSING'`. The message only names the file and how to prepare it (it carries no path and no SHA-256); the SHA-256, the size, the source URL and the exact place where the file must be put (`cachePath`, and `mirrorPath` when a mirror is set) are in the `missing` array of the error (see below).
- **Offline deployment** (a machine that cannot reach GitHub):
  1. On a machine with network access set `W_BIN_CACHE` to an empty folder and run a script that calls `ensureBins()` once:

     ```alias
     // prepare.mjs
     import WOrmMdb from 'w-orm-mdb'
     console.log(await WOrmMdb.ensureBins())
     ```

     (PowerShell: `$env:W_BIN_CACHE='D:\mirror'; node prepare.mjs`.) The folder now holds `w-orm-mdb/<sha256>/connMDB.exe`.
  2. Copy the whole folder to the offline machine and set `W_BIN_MIRROR=<that folder>` (and `W_BIN_OFFLINE=1` to forbid any network access). The first use copies the verified file into the local cache.
- **Where to put the file when it is missing offline**: read it from `err.missing[]`:

  ```alias
  try {
      await WOrmMdb.ensureBins()
  }
  catch (err) {
      if (err.code === 'E_OFFLINE_MISSING') {
          //err.missing[0]: { name, sha256, size, cachePath, mirrorPath, url, ... }; put connMDB.exe at cachePath (or mirrorPath)
          console.log(err.missing)
      }
  }
  ```

  The same `err.missing` is on the error that `select`, `createStorage`, … reject with when they need the file; there a credential-like word in the folder names of `cachePath` is masked (`***`), as in every diagnostic value of the package.

### Breaking changes: external executable

- `connMDB.exe` is no longer inside the npm package. The first use needs network access to GitHub or a mirror (see above); machines that cannot do either must be prepared as described under *Offline deployment*.
- The executable is no longer looked up under the working directory (`./src/` or `./node_modules/w-orm-mdb/src/`): it is found through the cache, so the process may run from any working directory.
- The temporary request and result files of each call (`_<id>_in.json`, `_<id>_res.json`, `_<id>_q<k>.jsonl`) are written to the operating system's temporary folder (`os.tmpdir()`), not next to the executable. They are deleted after the call (see [Time limit, unknown results and temporary files](#time-limit-unknown-results-and-temporary-files)).
- A failure to obtain the executable rejects the call with an `Error` that has a `code` (`E_OFFLINE_MISSING`, `E_HASH_MISMATCH`, `E_SIZE_MISMATCH`, `E_HTTP`, `E_NETWORK`, …) before any statement is run. Before, a missing executable rejected with the string `can not find folder for connMDB`.

### Condition (`find`) whitelist for `select` and `delAll`

`select(find)` and `delAll(find)` accept the same series wide whitelist (shared with the other `w-orm-*` packages through `cvOrmFind` of `wsemi`) and filter through one code path, so **the rows `delAll` deletes are exactly the rows `select` returns** for the same `find`. Anything outside the whitelist **rejects as a whole** (and emits `error`) before the model files are loaded, before the mdb file is opened and before any SQL is sent: nothing is ignored, reinterpreted or deleted. (The checks of the next paragraph, column names and value types against the model, run after the table has been read; they reject as a whole too and delete nothing.) The error message is `invalid find: <reason> at [<path>]`; the shared whitelist check never echoes the offending value (the column type check described below may quote it).

| Form | Meaning |
|---|---|
| `find` omitted, `undefined` or `{}` | all rows (for `delAll`: **every row is deleted**, see below) |
| `{ col: value }` | equality; several columns are combined with AND; the value is a string (no NUL, no lone surrogate), a finite number, a boolean, a valid `Date`, or `null` (`IS NULL`) |
| `$eq` `$ne` `$gt` `$gte` `$lt` `$lte` | comparison with a scalar (`null` only for `$eq` / `$ne`); several operators on one column are combined with AND |
| `$in` `$nin` | an array of scalars (no `null`), **at most 2000 values** (and at most 2000 distinct primary key values in the whole `find`); `$in: []` matches nothing, `$nin: []` rejects |
| `$and` `$or` | a non empty array of non empty condition objects, **at most 999 items** (the in memory filter runs on SQLite, which fails at 1000 flat items) |

Limits: nesting depth 32, `$in` / `$nin` at most 2000 values (Jet decides every primary key value one statement at a time, about 1.6 ms each, so 2000 values already take a few seconds; the same limit holds for the number of distinct primary key values in the whole `find`, spread over several arrays inside `$or` / `$and` or not, and a `find` over it rejects with `too many primary key values (> 2000)` after the table has been read and before Jet is asked about any key), at most 100000 nodes, column names of 1 to 128 characters matching `^[\p{L}_][\p{L}\p{M}\p{N}_]*$` (so no dots, quotes, hyphens, spaces or a leading `$`; Chinese letters are fine).

Everything else rejects, among them: a `find` that is not a plain condition object (`null`, an array, a string, a number, a boolean, a function, a `Date`, a `RegExp`, a `Map`, a class instance …, which are **never** treated as `{}`), `$not` `$nor` `$regex` `$options` `$exists` `$where` `$expr` `$like` `$ilike` and any other operator, `$and` / `$or` inside a column, sequelize `Op` symbols, a `RegExp` value, an array as a column value (write `$in`), `undefined`, functions, symbols, `BigInt`, `Buffer`, `NaN`, `±Infinity`, invalid `Date` and `String` / `Number` wrapper objects as values, symbol keys, getters and non enumerable keys, sparse arrays or arrays with extra properties, empty operator objects, empty `$and` / `$or` or a `{}` inside them.

On top of the whitelist the rows are filtered in memory through the model (`w-orm-reladb`), which rejects what cannot be translated with its meaning intact (an empty table cannot show which columns exist, so there a column that the model lists but the table lacks is only rejected once the table has rows): values that do not fit the column type (for example `'abc'` against a numeric column, or a date string without a time such as `'2026-01-01'`; a date-time string without a zone is taken as the wall-clock time it states, as Jet stores no zone; a `Date`, an epoch number or a string with a zone is an instant, and its wall-clock time on the host is what gets compared) and column names that the model does not list or that Jet does not have. Dates are compared as wall-clock time, so the result does not depend on the host time zone or on daylight-saving shifts (a Jet value such as `9999-12-31 23:59:59` is no longer mistaken for year 10000 on hosts west of UTC). A `DATE` column of the model whose Jet values cannot be read as dates (for example a text column declared as `DATE`) makes `select` (with or without a `find`) and `delAll` with a `find` reject as a whole, even when the `find` does not use that column; `delAll()` without a `find` is not affected. **Only columns declared with a type that maps to a Jet column type can be used in a `find`:** `STRING` `TEXT` `CHAR` `CITEXT` `UUID` (text), `INTEGER` `BIGINT` `SMALLINT` `MEDIUMINT` `TINYINT` (integer), `FLOAT` `REAL` `DOUBLE` `DECIMAL` `NUMBER` (number), `DATE` `DATEONLY` (date-time) and `BOOLEAN` (yes/no). A `find` that uses a column declared with any other type (`TIME`, `ENUM`, `JSON`, `JSONB`, `BLOB`, `UUIDV1`, `UUIDV4`, `NOW`, `ARRAY`, `RANGE`, `GEOMETRY`, `GEOGRAPHY`, `HSTORE`, `INET`, `CIDR`, `MACADDR`, `TSVECTOR`) rejects as a whole with `invalid find: column type <TYPE> is not supported at [find.<column>]` (any operator, `null` and nested `$and` / `$or` included; the message never contains the value), before the table is read and before anything is deleted. Jet has no such column types (and no time-only type), so such a declaration is a mistake, and the in memory filter would compare the column differently from Jet: letter case matters, date-time text is compared as text, so `delAll({ name: { $ne: 'APPLE' } })` would also delete `apple`. Declare the column as `STRING` / `TEXT`, `INTEGER`, `DOUBLE`, `DATE` (a Jet time-only value is stored with the date 1899-12-30 and compares correctly) or `BOOLEAN`, whichever matches its Jet type. A column of another type does no harm as long as no `find` uses it (`select()` and `delAll()` without a `find` are not affected; a model with an `ARRAY`, `GEOMETRY` or `GEOGRAPHY` column already made every `select` fail before this release, and still does). Note that a Jet DATETIME column declared as `STRING` or `TEXT` is accepted but compared as text, so `$eq` / `$ne` with a space separated date-time string misbehave; declare it as `DATE`. Column names in a `find` must match the model exactly (`ID` for `id` is rejected). A column whose name is outside the grammar above (for example `p$x`) can still be read with `select()` but can no longer be used in a `find`.

Primary key conditions (`{ id: value }`, `$eq` `$ne` `$in` `$nin`) are decided by Jet itself, with the same rules as `selectByPk`, `del` and `insert`: the strings `'K2 '` and `'k2'` are the same key (letter case, trailing spaces, full width forms and kana are ignored). A `$ne` / `$nin` value that is not a valid key (a boolean, a `Date`, `''` or a type that does not fit the key column) rejects, because treating it as "matches nothing" would turn the negation into "matches everything"; in positive conditions such a value simply matches no row. `{ id: { $ne: null } }` is not such a value: like on every other column it means "is not NULL" (a primary key is never `NULL`, so it matches every row) and the portable form `{ $and: [{ id: { $ne: null } }, { id: { $ne: x } }] }` works on a primary key too; take care with `delAll({ id: { $ne: variable } })`, which deletes every row when the variable is `null`. A bound of `$gt` `$gte` `$lt` `$lte` on the primary key is compared by the in memory filter like a bound on any other column of that type: a valid key value is used as it is, a non integer number against an integer key (`{ k: { $gt: 2.5 } }`) or a string of more than 255 characters compare correctly, and a bound that does not fit the column type (`'abc'` or a boolean against an integer key) rejects.

Differences from MongoDB you should know: `NULL` follows SQL three valued logic, so `$ne` and `$nin` do not match rows whose column is `NULL`. To say it explicitly use the portable forms (they return the same rows on every `w-orm-*` package): leave `NULL` out with `{ $and: [{ f: { $ne: null } }, { f: { $ne: x } }] }`, or keep it with `{ $or: [{ f: null }, { f: { $ne: x } }] }`. Strings are compared by Jet and by the in memory filter without regard to letter case (`{ name: 'PETER' }` finds `peter`), and there is no pattern matching: to search for a substring, `select()` and filter in memory. A Yes/No column cannot hold `NULL` in Jet (it is stored as false), so `{ flag: { $ne: true } }` also returns rows that were written without a value.

**`delAll` needs care.** `delAll()`, `delAll(undefined)` and `delAll({})` delete every row without asking; only a condition makes it a partial delete. Use it sparingly and prefer `del` for single rows; a `find` that is not a condition object rejects instead of deleting everything. Check what a condition matches with `select(find)` first. If the condition comes from a variable that may be `undefined`, `null` or an empty array, decide that yourself before calling: `undefined` values and `$nin: []` reject (they are never ignored), `$in: []` matches nothing.

### Breaking changes: condition whitelist

The condition syntax was cut down to the whitelist above (series wide, issue "condition whitelist"). The "before" column is what the previous release (1.0.36, with `w-orm-reladb` 1.1.9) did, checked by running it against an eleven row table; there is no transition period.

| `find` | before (1.0.36) | now |
|---|---|---|
| `null`, `[]`, `[{ id: 'a' }]`, a string, a number, `true`, a `BigInt`, a `Symbol`, a `Proxy` around `{}` as the whole `find` | `select` returned **every row** and `delAll` **deleted every row** (treated as `{}`) | rejects: `invalid find: condition must be a plain object …` (a `Proxy` around `{}`: `an empty find must be an ordinary object`) |
| `$not` (on a column and at document level), `$nor`, `$exists` | supported | rejects (`unsupported operator`); express it with `$ne` / `$nin` / `$gt` … / `$and` / `$or` (see the portable forms above) |
| `$regex` with `$options`, a `RegExp` value | substring match, case insensitive (`{ name: { $regex: 'pet' } }` matched `peter` and `Peter`) | rejects; use equality (case insensitive) or `select()` and filter in memory |
| an array as a column value, `{ id: ['a', 'b'] }`; a scalar as `$in`, `{ id: { $in: 'a' } }` | treated as `$in` | rejects: `array value is not supported`, `value must be an array`; write `{ id: { $in: ['a', 'b'] } }` |
| sequelize `Op` symbols as keys (`Op.or`, `Op.in`, `Op.like`, `Op.and`, `Op.not` …) | accepted | rejects: `symbol key is not allowed` |
| `null` inside `$in` | accepted (`{ name: { $in: [null, 'abc'] } }` matched the `NULL` row and `abc`) | rejects; use `{ $or: [{ col: null }, { col: { $in: […] } }] }` |
| `null` inside `$nin` | accepted (`$nin: [null]` meant "is not NULL") | rejects; use `{ col: { $ne: null } }`, or drop the `null` (`$nin` already skips `NULL` rows) |
| `$nin: []` | matched **every row** (`delAll` deleted all) | rejects |
| `$and: [{}]`, `$or: [{}]` | matched **every row** | rejects: `empty condition` |
| `undefined` or a `BigInt` as a primary key value, `{ id: undefined }`, `{ id: { $in: ['a', undefined] } }`, `{ id: 123n }`, `{ id: {} }` | matched no row (`{ id: { $in: ['a', undefined] } }` matched `a`); `delAll` deleted nothing (on the other columns `undefined` already rejected) | rejects: `undefined is not allowed`, `unsupported value type`, `empty operator object` |
| a `String` / `Number` wrapper object as a primary key value, `{ id: new String('a') }` | unwrapped and matched (on the other columns it already rejected) | rejects: `unsupported value type` |
| a string containing NUL or a lone surrogate as a value | matched no row | rejects |
| a getter or non enumerable property, an array with extra properties | accepted (the getter was called) | rejects: `accessor property is not allowed`, `non-enumerable` |
| a column name outside `^[\p{L}_][\p{L}\p{M}\p{N}_]*$` (for example `p$x`) | accepted when the model listed that column | rejects: `unsupported column name` |
| `$in` / `$nin` with more than 2000 values | accepted (5000 values worked; every primary key value costs one statement) | rejects: `array is too large (> 2000)` |
| `$and` / `$or` with 999 items | database error `Expression tree is too large` | accepted; the limit is 999 items |
| `$and` / `$or` with more than 999 items | database error `Expression tree is too large` | rejects: `array is too large (> 999)` |
| a chain of 32 nested `$and` levels | rejects (`find is too deep`) | accepted (the limit is 32 levels) |
| error message format | `invalid find: unsupported operator [$foo] at [name.$foo]` | `invalid find: unsupported operator [$foo] at [find.name.$foo]` (the path starts with `find`, and the wording of the value errors changed: `value must be a string, finite number, boolean, Date or null` became `unsupported value type [x]`; a primary key value that is not valid under `$ne` / `$nin` used to reject with `invalid id in negative condition: <value>` and now with `invalid find: invalid primary key value in negative condition at [find.id.$ne]`, without echoing the value) |

Unchanged: a `find` that is a function, a `Date` or a class instance rejects, `$and: []` / `$or: []` reject, unknown or misspelled column names reject, and `{ id: { $ne: undefined } }` keeps rejecting. (Since the release after 1.0.38 `{ id: { $ne: null } }` is accepted and means "is not NULL", and a primary key range bound that does not fit the key type is compared by the column type or rejects instead of silently matching nothing.)

`select(null)` and `delAll(null)` style calls must become `select({})` / `delAll({})` (or no argument).

### Well-formed strings

`w-orm-mdb` and the Jet engine exchange text through UTF-8 (the `connMDB.exe` bridge), which turns a **lone surrogate** (a UTF-16 half of a pair; `str.isWellFormed()` is `false`) into U+FFFD. Written that way, two different keys became one key (an overwrite, or a `del` that hits another row), a value read back differently from the value written, and a table name could point at another table. The series wide rule (shared with the other `w-orm-*` packages, decided by `chkOrmStr` / `chkOrmData` of `wsemi`) is therefore to **reject such strings instead of storing something else**. U+FFFD itself, emoji and other paired surrogates are well formed and work as before.

| Where | Rule |
|---|---|
| Primary key (the key of `selectByPk` / the pk column of `insert`, `insertBulk`, `save`, `del`) | a string must contain **no NUL and no lone surrogate** |
| Data written by `insert`, `insertBulk`, `save` | key names and string values, at any depth (nested objects, array elements, `Map`, `Set` …, also keys that are not columns of the model) must contain **no lone surrogate**; a NUL inside a value is not part of this check |
| `opt.db`, `opt.cl`, `opt.url`, `opt.storage`, `opt.fdModels`, `opt.pk` | no lone surrogate; the constructor throws `invalid opt.<name>: string contains lone surrogate` |

What happens with a string that fails (it never depends on `opt.autoGenPk`: a lone surrogate id is never replaced by a generated id):

| Function | Result |
|---|---|
| `insert`, `insertBulk` | rejects as a whole **before** the model is loaded and before anything is written, `error` event once, no `change`; the lowest index wins |
| `save` | that item is `{ n: 1, nInserted: 0, nModified: 0, ok: 0, err }`, the other items are processed as usual; also with `autoInsert: false` |
| `del` | that item is `{ n: 0, nDeleted: 0, ok: 0, err }` (it used to be a silent `ok: 1`), the other items are processed as usual |
| `selectByPk` | `null` (without loading the model or asking Jet) |
| `select`, `delAll` | `invalid find: …` as before |

Messages use a fixed vocabulary and **never echo the value**: `invalid id: string contains lone surrogate at [data[1].id]` (`string contains NUL` for a NUL in a key), `invalid data: string contains lone surrogate at [data[1].meta.tags[1]]` (a bad key name is shown as `<invalid key>`), `invalid opt.cl: string contains lone surrogate`. The path starts with the batch index and follows `opt.pk` for the key column. The primary key of every row becomes read-only once it has been checked and normalized, so user code that runs while the statements are built (a custom `toString` …) cannot change the key of another row of the same batch (the call fails as a whole instead). The checks run on a copy that is taken when `insert`, `insertBulk`, `save` or `del` is called, and only that copy is written (changing your object, or a prototype it shares, right after the call does not change what is written; see [What you give is copied](#what-you-give-is-copied-and-what-counts-as-a-row)). A row that is not a plain object (a class instance, `Object.create(proto)`, an object with a custom `Symbol.toStringTag` …; a no-data input such as an empty object or an object with only unrelated getters stays "no data", as before) is flattened into a plain object holding its **own enumerable properties** only (inherited fields and class getters are neither read nor written, and a `toJSON` of the row is not called; up to 1.0.124 they were read and written), so an own getter with side effects or one that answers differently the second time, or an array shared with your object that you change after the call, cannot make the checked value differ from the written one. Nested class instances are copied and keep their prototype, but the accessors they inherit are not called; a `Map` inside a row keeps its key objects (shared references, not covered). The constructor options are read once as well (every enumerable option and every option name the package reads, enumerable or not; an options value that is given but is not an object throws `invalid opt: must be an object`). As a last line of defence every string that reaches the SQL text is checked once more (`invalid data: string contains lone surrogate`, without a path), which also covers values produced by `toString`, and so is every table or column identifier (`invalid identifier: string contains lone surrogate`). A `String` wrapper object is checked through its string value and, like any value, written as the plain string (a wrapper as primary key is unwrapped first).

**Existing data is not migrated.** Before this release a lone surrogate in a value was stored as U+FFFD (the original cannot be recovered), and such a key could not be written at all. To find rows that may have been affected:

```js
let rows = await wo.select()
let suspects = rows.filter((r) => Object.values(r).some((v) => typeof v === 'string' && v.includes('�')))
```

U+FFFD is a legal character, so review the result by hand. Be careful with `del`: Jet compares text without regard to letter case, trailing spaces, width, kana and **supplementary plane characters**, so `'a'`, `'a😀'` and `'a�'` are the same key to Jet (`selectByPk('a😀')` returns the row `'a'`, and `del` removes it). This is how the Jet collation works (like the letter case rule, and like `mssql` of `w-orm-reladb`); the package does not change it. If you need exact comparisons, keep such strings out of key columns, or clean up through another column (`delAll({ name: … })`) after checking with `select`.

### Breaking changes: well-formed strings

The "before" column is what the previous release (1.0.39) did, measured with the new test suite run against it.

| Case | before (1.0.39) | now |
|---|---|---|
| a lone surrogate in a value (any column, also nested in an array) written by `insert`, `insertBulk`, `save` | stored as U+FFFD (`'a\uD800'` read back as `'a�'`) | `insert` / `insertBulk` reject as a whole, nothing written; `save`: that item `ok: 0` |
| a lone surrogate in a key name of the written object (even a key that is not a column) | ignored | rejects the same way |
| `del` with a primary key containing NUL or a lone surrogate | `{ n: 0, nDeleted: 0, ok: 1 }` | `{ n: 0, nDeleted: 0, ok: 0, err: 'invalid id: … at [data[0].id]' }` |
| `save` with such a primary key and `autoInsert: false` | `{ n: 0, …, ok: 1 }` | `ok: 0` with `err` |
| `save` with such a primary key and `autoInsert: true` | `ok: 0`, the message echoed the key | `ok: 0`, fixed message (no echo) |
| `insert` / `insertBulk` with such a primary key | rejected, the message echoed the key (`invalid data[0].id[…]`) | rejected: `invalid id: … at [data[0].id]` |
| messages for a primary key that is too long (> 255 characters), does not fit the column type, or is missing (`del`), and the `save` retry message | the key value was part of the message | no value in the message (`invalid data[1].id, can not be stored: exceeds 255 characters`, `invalid data[0].id, type mismatch with pk column […] in model […]`, `can not save data[0].id, id exceeds 255 characters`, `invalid data[0].id`) |
| constructor with a lone surrogate in `opt.db`, `opt.cl`, `opt.url`, `opt.storage`, `opt.pk` | accepted (a lone surrogate table name or path pointed at another table or file) | throws `invalid opt.<name>: string contains lone surrogate`; a `String` wrapper object in these options is treated as not given and the default is used, like any other value that is not a primitive string (such as `5`, `{}` or `''`). Since the version after 1.0.127 this holds only for `opt.pk`, the others are refused, see *invalid `opt`, `url`, `db`, `cl`, `storage` and `fdModels`* below |
| `insert`, `insertBulk`, `save`, `del` with `useStable: true` (the default) | the data was copied when the queue got to the call | the data is copied when the function is called; a row that is a class instance or inherits properties is flattened then (up to 1.0.124 the enumerable own and inherited properties and the prototype accessors were kept; later versions keep the own enumerable properties only) |
| the options object passed to the constructor | the defaults were written back into your object and every option was read again on each use; a non object (`null`, a string …) threw a `TypeError` by accident | your object is read once and left untouched; changing it afterwards has no effect on the instance; a non object still throws `TypeError: invalid opt: not an object` (since the version after 1.0.127 `Error: invalid opt: must be an object`, and `null` counts as not given) |

Unchanged: a primary key longer than 255 characters (`del` answers `ok: 1`, `n: 0`; `selectByPk` `null`), NUL inside a value (Jet's own error), `U+FFFD` and paired surrogates anywhere.

### Breaking changes: date conditions as wall-clock time

Jet stores a DATETIME as a wall-clock time without a time zone. Date conditions on columns other than the primary key (columns the model declares as `DATE`) are now compared as wall-clock time (needs `w-orm-reladb` 1.1.14 or later), instead of as instants in the host time zone. The "before" column is what the previous release (1.0.40) did, measured with the new test suite run against it (10 host time zones, a real mdb file).

| Case | before (1.0.40) | now |
|---|---|---|
| a host west of UTC (for example `America/Los_Angeles`, `America/New_York`, `America/Sao_Paulo`) and a row with the usual "never expires" value `9999-12-31 23:59:59` | the value became year 10000 and range conditions were wrong: `delAll({ expires: { $lt: today } })` **deleted that row**, and the value itself was rejected as a condition (`does not match column type [date]`) | the row is not matched by `$lt today`; the value is accepted as a condition |
| a host with daylight saving (for example `Europe/Berlin`, `America/New_York`, `Australia/Lord_Howe`) and a wall-clock time that the host skips (`2026-03-29 02:30:00` in Berlin) or repeats | the time was shifted to another one, so equality and range conditions answered wrongly; the skipped time was rejected as a condition value | compared as written (no shift); a skipped time is a valid condition value |
| a string without a zone, `'2026-10-20T00:00:00'` or `'2026-10-20 00:00:00'` | read as local time of the host | taken as the wall-clock time it states, the same on every host |
| a `Date`, an epoch number or a string with a zone (`'...Z'`, `'+08:00'`) as condition | an instant in the host zone | still an instant; its wall-clock time on the host is what is compared (`new Date(2026, 0, 1)` is `2026-01-01 00:00:00`) |
| a host east of UTC without daylight saving (`Asia/Taipei`, `UTC`, `Asia/Kolkata`) | correct | unchanged |
| a `DATE` column whose Jet value cannot be read as a date (for example a text column declared as `DATE`, holding `'garbage'`) | the value became the text `Invalid date` and **matched** `$gt` / `$gte` / `$ne` conditions, so `delAll` deleted that row; `select()` returned every row | `select` (with or without a `find`) and `delAll` with a `find` **reject as a whole**: `invalid data: date can not be converted to floating time at [row[<index>].<column>]` (no value in the message); `delAll()` without a `find` and an empty table are not affected |

Unchanged: a date string without a time (`'2026-01-01'`) rejects, `DATEONLY` columns compare by day, primary keys are decided by Jet, and a model without unreadable `DATE` values sees no difference on hosts without a negative UTC offset or daylight saving.

### Breaking changes: column types in a `find`

A `find` may now only use columns that the model declares as `STRING` `TEXT` `CHAR` `CITEXT` `UUID`, `INTEGER` `BIGINT` `SMALLINT` `MEDIUMINT` `TINYINT`, `FLOAT` `REAL` `DOUBLE` `DECIMAL` `NUMBER`, `DATE` `DATEONLY` or `BOOLEAN` (see the whitelist section above). Any other declared type (`TIME`, `ENUM`, `JSON`, `JSONB`, `BLOB`, `UUIDV1`, `UUIDV4`, `NOW`, `ARRAY`, `RANGE`, `GEOMETRY`, `GEOGRAPHY`, `HSTORE`, `INET`, `CIDR`, `MACADDR`, `TSVECTOR`) in a `find` rejects as a whole: `invalid find: column type <TYPE> is not supported at [find.<column>]`, before the table is read and before anything is deleted. The "before" column is what the previous release (1.0.40) did, measured against a real mdb file with rows `apple` / `banana` / `cherry` (`value` 5 / 10 / 100, date-times 2020-01-01 10:00, 2026-05-01 10:00, 2099-01-01 00:00).

| Column declared as | before (1.0.40) | now |
|---|---|---|
| `ENUM`, `JSON`, `JSONB`, `BLOB`, `UUIDV1`, `UUIDV4`, `NOW`, `RANGE`, `HSTORE`, `INET`, `CIDR`, `MACADDR` or `TSVECTOR` on a Jet text column | letter case was not ignored (Jet ignores it): `delAll({ name: { $ne: 'APPLE' } })` **also deleted `apple`** (Jet matches only `banana` and `cherry`), `{ name: 'APPLE' }` and `$in: ['APPLE', …]` missed `apple` | rejects |
| the same types on a Jet DATETIME column | date-time values were compared as text, so a space separated condition never equals the stored `T` separated value: `delAll({ dt: { $ne: '2026-05-01 10:00:00' } })` **also deleted the row with exactly that time**, `$eq` found nothing | rejects |
| `ENUM` or `BLOB` on a Jet number column | numbers were compared as text: `{ value: { $lt: 50 } }` also matched `100`, `{ value: { $gt: 9 } }` matched nothing | rejects |
| `TIME` on a Jet DATETIME column (Jet has no time-only type) | no conversion and no check, compared as text: on rows `08:30` and `20:30`, `delAll({ dt: { $gt: '12:00:00' } })` **deleted both rows** (Jet itself matches only `20:30`), `$lt: '12:00:00'` matched none | rejects; declare the column as `DATE` (a time-only value is stored with the date 1899-12-30) |
| `ARRAY`, `GEOMETRY` or `GEOGRAPHY` | every `find` (and `select()`) failed with an internal message of the underlying library (`values.map is not a function`, `GeometryType undefined not supported`) | a `find` using the column rejects with the message above; `select()` still fails as before |
| a column of a supported type (including `STRING` on a text column, `DOUBLE`, `INTEGER`, `BOOLEAN`, `DATE`) | correct | unchanged |

If a model declares such a type on a column that you filter on, change the declaration to the type that matches the Jet column (text `STRING` / `TEXT`, number `INTEGER` / `DOUBLE`, date-time `DATE`, yes/no `BOOLEAN`); the mdb file itself needs no change, the declaration lives in the model only. A Jet DATETIME column declared as `STRING` or `TEXT` is still accepted but compared as text (same misbehaviour as the second row); declare it as `DATE`.

### Breaking changes: a primary key that is given but not a string, and inputs that throw when read

The "before" column is what the previous release (1.0.74) did, measured with the new test suite and a probe run against it (real mdb file, `users` table with a string primary key column).

**Primary keys.** Only three values mean "no primary key given": `undefined`, `null` and `''` (also a missing key). With `autoGenPk: true` a key is generated for them, with `autoGenPk: false` the call rejects as before (`invalid data[0].id, autoGenPk is false`). Any other value that is not a valid primary key is a key that **was given**, and it is no longer replaced by a generated one. Valid keys are non-empty primitive strings and finite primitive numbers (a finite number is stored as the text `String(v)` in a string key column, and as the number in a number key column, as before). This differs from the string-keyed `w-orm-*` packages on one point: they reject every number, because their keys are always strings, and their message ends `not a string`; here the model may declare a number key column, so finite numbers stay valid and the message reads `not a string or finite number` (the same sentence as `w-orm-reladb`, which also accepts finite numbers).

**Limit for fixed-point key columns.** A `CURRENCY` or `DECIMAL` value is read back as a JavaScript number, which holds about 15 significant digits. Primary keys of such a column that have more digits can become the same number and can then not be told apart. Use a text column for such keys. The same holds for every other column of these types: the value is stored in full, but a value with more than 15 significant digits is read back as an approximation. Use a text column for amounts that must come back exactly.

| Case | before (1.0.74) | now |
|---|---|---|
| `insert`, `insertBulk`, `save` with `id` of `true`, `false`, `{}`, `[]`, a `Date`, a `BigInt`, a `Symbol`, `NaN`, `±Infinity`, `new String('')` and `autoGenPk: true` (the default) | the row was **written under a newly generated key** (the call answered `ok`) | `insert` / `insertBulk` reject as a whole before anything is written: `invalid id: not a string or finite number at [data[0].id]` (one `error` event, no `change` event); `save`: that item `{ ok: 0, err: 'invalid id: not a string or finite number at [data[0].id]' }`, the other items are processed |
| the same with `autoGenPk: false` | rejected as a whole (also `save`): `invalid data[0].id, autoGenPk is false` | the same new message and the same channels as above (`insert` / `insertBulk` reject as a whole, **`save` no longer rejects as a whole**: that item `ok: 0`) |
| `id` as a `String` or `Number` wrapper object (`new String('a')`, `new Number(5)`) | unwrapped and treated like the primitive: `selectByPk(new String('a'))` returned the row `a`, `del([{ id: new String('a') }])` **deleted it**, writes stored the unwrapped value | not a valid key (primitives only, like the whitelist of `find` and the `is…` functions of `wsemi`): `selectByPk` answers `null`, `del` answers `ok: 0`, writes reject as above |
| `del` / `selectByPk` with a key that was given but is not valid (`true`, `{}`, `[]`, `BigInt`, …) | `del`: `ok: 0` (`invalid data[0].id`); `selectByPk`: `null` | unchanged |
| `id` missing, `undefined`, `null`, `''` | key generated (`autoGenPk: true`) or `invalid data[0].id, autoGenPk is false` | unchanged |
| a finite number as `id` (`5`, `0`) | valid | unchanged |

**Inputs that throw when read** (a revoked `Proxy`, an object whose `Symbol.toStringTag` getter or whose `ownKeys` trap throws, an object whose `get` trap throws): the arguments are checked with `chkReadable` of `wsemi` after the plain type check fails, so "unreadable" is told apart from "readable but of the wrong type". An unreadable input is rejected through the failure path the call already has, with a fixed message that holds neither the value nor the original exception text. A readable input of the wrong type is handled as before.

| Case | before (1.0.74) | now |
|---|---|---|
| `insert`, `insertBulk`, `save`, `del` with an unreadable `data` | rejected with the text of the exception thrown while copying (for example `Cannot perform 'IsArray' on a proxy that has been revoked`); no `error` event | rejected with `invalid data: must be a readable value`; one `error` event whose `data` argument is `null`; nothing is written or deleted |
| `insert`, `insertBulk`, `save`, `del` with an unreadable value **inside** `data` (a row's `id` or field value, an array element after the first, an accessor that throws, a typed-array field whose `get` trap throws) | rejected with the text of the exception thrown while copying; no `error` event | rejected with `invalid data: must be a readable value`; one `error` event whose `data` argument is `null`; nothing is written or deleted. The copy step does not tell the top level from a nested value and does not tell the reason: a value that is readable but cannot be copied (a `Date` whose prototype is `null`, an object nested too deeply) gets the same message |
| `insert`, `insertBulk`, `save`, `del` with a `data` that copies without error but whose prototype chain throws when it is judged (an object whose prototype is a `Proxy` with a throwing `ownKeys` or `getPrototypeOf` trap, with or without own properties) | taken as "no data": resolved silently with `{ n: 0, nInserted: 0, ok: 1 }` (`insert`, `insertBulk`) or `[]` (`save`, `del`); no `error` event | versions after 1.0.129: the traps are not triggered; the own fields are the row, and without own fields the `data` counts as "no data" (up to 1.0.129: rejected with `invalid data: must be a readable value`). A `data` that is judged to be "no data" and cannot be read (a function whose `Symbol.toStringTag` getter throws) is rejected with that message and one `error` event whose `data` argument is `null`. The extra read happens only then, so a valid `data` is not read one more time; a readable value that is not an object or array (`5`, `null`, a string, `{}`, `[]`, a `Map`, a `Date`, a typed array) still answers as before |
| any function with an unreadable `option` (revoked `Proxy`, or a `get` trap that throws) | rejected with the text of the exception thrown while reading `option.instance` (or `returnList`, `autoInsert`), outside the failure path (no `error` event) | rejected with `invalid option: must be a readable value`; one `error` event with `data` `null` |
| `option.instance`, `option.returnList` or `option.autoInsert` is a getter that throws, or `option` is a `Proxy` whose `get` trap throws only for string keys | rejected with the exception's text, no `error` event | rejected with `invalid option.instance: must be a readable value` (respectively `option.returnList`, `option.autoInsert`); **one `error` event** (`data` `null`); the text of the exception is not passed on |
| `selectByPk` with an unreadable `pk` (revoked `Proxy`, throwing `Symbol.toStringTag`) | `null` | rejected with `invalid pk: must be a readable value`, one `error` event; a readable value that is not a string (`5` is valid; `true`, `{}`, …) still answers `null` |
| constructor with an `opt` that is a revoked `Proxy`, or whose `ownKeys` or `get` trap throws | the engine's `TypeError` or the trap's own exception | throws `invalid opt: must be a readable value` |
| constructor with an unreadable `opt.url`, `db`, `cl`, `fdModels`, `modelType`, `pk`, `storage`, `autoGenPk`, `useStable` or `useEncryption` | taken as "not a string / boolean" and replaced by the default | throws `invalid opt.<name>: must be a readable value`; a readable value of the wrong type (`5`, `{}`, `''`, a `String` wrapper) still takes the default (since the version after 1.0.127 not for `url`, `db`, `cl`, `fdModels` and `storage`, see *invalid `opt`, `url`, `db`, `cl`, `storage` and `fdModels`* below) |
| constructor with an `opt` member (any of the 11 option names other than `logDetail` and `funLog`) that is a getter which throws, or an `opt` whose `get` trap throws only for string keys | throws the exception's own text | throws `invalid opt.<name>: must be a readable value` (the first member read); the text of the exception is not passed on. A getter that throws on a key that is not an option name gives `invalid opt: must be a readable value` (the key name is not echoed) |
| constructor with an `opt.logDetail` or `opt.funLog` that is a getter which throws (own, non-enumerable or inherited), or an `opt` whose `get` trap throws for one of these two keys | throws the exception's own text | **the constructor succeeds** and the option counts as not given (the default: `logDetail` off, no `funLog`); nothing of the exception is passed on. The diagnostic output never makes a call fail, so these two options are the exception to the rule above; each of the two is judged on its own (`funLog` still works when `logDetail` throws, and the other way round), and any other option that throws is still reported (`invalid opt.<name>`). A value that is itself unreadable (a revoked `Proxy`) is handed to wsemi's `getDiag` as before |

Unchanged: a `data` that is readable but not an object or array (`5`, `null`, a string) still answers `{ n: 0, nInserted: 0, ok: 1 }` (`insert`, `insertBulk`) or `[]` (`save`, `del`); a `find` that throws when read is rejected by the condition check (`invalid find: …`, one `error` event). Accessors that a row inherits from a prototype (a class instance's getters) are no longer read (versions after 1.0.124), so one that throws does not affect the call. A rejection after the copy (`invalid id: …`, a string with a lone surrogate) keeps the copy as the `data` of its `error` event.

### Breaking changes: model files are never rewritten, table names must be file names

`opt.cl` names the model file that is loaded from `opt.fdModels` (`<cl>.js` or `<cl>.json`), so it has to be usable as a file name: a string without `/`, `\`, NUL or a lone surrogate, not empty, not `.` or `..`, and on Windows without `< > : " | ? *` and control characters.

| Case | before | now |
|---|---|---|
| no column of a model is marked as the primary key | the model file was **rewritten** (`primaryKey: true` was inserted in the column named by `opt.pk`; a json file lost its comments) | the file is left as it is; the column named by `opt.pk` is taken as the primary key in memory |
| `opt.cl` holds a path, for example `../users` | the file **outside** `opt.fdModels` was loaded and run, and possibly rewritten | every function rejects with `can not import model: …`; no file is read or written |
| `opt.cl` is `constructor` (or another key of `Object.prototype`) and the model file defines a different name | a value of `Object.prototype` was used as the model | rejects with `can not find model [constructor]` |
| `genModelsByTabs` with a table name that is not a file name, or a type that is not a name of sequelize's `DataTypes` (`STRING(100)`, `DataTypes.STRING`) | the name and the type were written into the model file as code | throws `invalid table name: …` / `invalid type: …` before any folder or file is created |
| `genModelsByTabs` can not create the folder or write a file | a line on the console, and the remaining tables went on | throws `invalid fd: can not create the folder` / `can not write model file (file 1 of 3, 0 written before it)`; files already written stay |
| message of a `find` value that does not match its column type | `invalid find: value [garbage] does not match column type [date] at […]` | `invalid find: value does not match column type [date] at […]` (the value is not echoed) |

### Breaking changes: only an own enumerable primary key counts as given

The primary key of a row (`id`, or the column named by `opt.pk`) counts as **given** only when it is an **own enumerable property of the object you passed**. A key that is merely **inherited** (a prototype that holds `id`, a class `get id()` with or without a setter, a frozen prototype, or an `id` that was added to `Object.prototype`) or that is an own property but **not enumerable** counts as **not given**, whatever its value or type (a finite number included). A class that keeps its key behind a `get id()` / `set id(v)` pair (the instance has no own `id`) is therefore also "not given": set `id` as an own data property (`this.id = …` in a constructor without an accessor, or `Object.assign`) to have it used. Before, `insert`, `insertBulk`, `save` and `del` copied the row together with its inherited properties and used the inherited value as the key, so a row that carried no key of its own could be written under, or could update, skip or delete, a row it was never meant to touch. The "before" column is what the previous release did, measured with the new test suite against it (real mdb file, `users` table with a string primary key column, a row with the same key value already in the table).

| Case: the key is only inherited, or own but not enumerable | before | now |
|---|---|---|
| `insert`, `insertBulk`, `save`, no row with that value in the table | the row was written **under the inherited value** (`Object.create({ id: 'a9' })` was stored as `a9`; an inherited number `123` as `'123'`) | `autoGenPk: true`: a new key is generated and the row is written under it; `autoGenPk: false`: rejected as a whole, `invalid data[0].id, autoGenPk is false` (the answer for a row without a key) |
| `insert` with a row of that value already in the table | skipped without a word (`nInserted: 0`) | the row is written under a new key (`autoGenPk: true`) or rejected (`false`); the existing row is untouched |
| `insertBulk` with a row of that value already in the table | rejected as a duplicate key | same as the line above |
| `save` with a row of that value already in the table | the existing row was **overwritten** (`nModified: 1`) | a new row is written (`autoGenPk: true`) or the call is rejected (`false`); the existing row is untouched |
| `del` with a row of that value already in the table | the existing row was **deleted** (`nDeleted: 1`) | that item answers `ok: 0` with `invalid data[0].id` (the answer for a row without a valid key); nothing is deleted |
| the same, with an `id` defined on `Object.prototype` and a row that has no `id` of its own | the row was written under that value | as above (no key given) |
| the key is an own enumerable property, also one that shadows an inherited `id`, or an own accessor (read once while the row is copied) | key used as given | unchanged |
| the key is an own non-enumerable property and no inherited `id` exists | already treated as not given (the copy of the row does not carry it) | unchanged |
| a field that is not the primary key is inherited or a class getter (`Object.create({ name: 'x' })`) | written with the inherited value | unchanged up to 1.0.124; not written in later versions |
| `selectByPk` | takes the key itself, a row object answers `null` | unchanged |

An inherited value that is `undefined`, `null` or `''` was already "not given". Versions after 1.0.124 do not read an inherited getter at all.

### Time limit, unknown results and temporary files

Every operation starts `connMDB.exe` one or more times and exchanges the request and the answer through files.

- **`opt.queryTimeoutMs`** (default `300000`, five minutes) limits each start of the executable. It takes an integer from 1 to 2147483647; anything else counts as not given. One operation can start the executable several times and each start has the full limit. When the limit is reached the executable is ended and the operation rejects with an `Error` whose `message` is `query timeout` and whose `code` is `TIMEOUT`. The instance stays usable. Raise the limit when you write very large batches in one call. A row costs far more in `save` than in `insertBulk` (20 times or more in our tests), so `save` reaches the limit with far fewer rows: split a large `save` into several calls, or raise the limit. The same value is also the longest time a write waits for a lock held by another process (see the next section).
- **A write whose answer is missing may or may not have taken effect.** The package never repeats such a write by itself: **query the data first, then decide whether to repeat it.**

  | Rejected with | What happened | A write in that call |
  |---|---|---|
  | `query timeout` (`code: 'TIMEOUT'`) | the executable was ended at the time limit | not known |
  | `can not read result file of connMDB.exe` | the executable answered, but its result file could not be read (tried up to 4 times while it is in use) or does not hold what the executable writes (JSON in valid UTF-8, with a result for every statement) | not known |
  | `can not read query results of connMDB.exe` | the rows of a query are missing, unreadable or not valid (JSON objects in valid UTF-8), or their number is not the one the executable reported; you never get a part of the rows, and "not found" is never concluded from them | `save`, `delAll` and the check for existing keys of `insert` stop there; check before repeating |
  | `connMDB.exe did not produce result file`, or the text of the failure to run it | the executable ended without an answer | not known if it had already been started |
  | any other text | Jet refused the statement, or the executable failed as a whole | not applied when Jet refused the statement; an `insert` of several rows, `insertBulk` and a `delAll` with a condition are undone as a whole. For `save` and `del` Jet's refusal is not a rejection but the `err` of that row |

- **Temporary files.** While the executable runs, its request file, result file and query output are in the temporary folder of the operating system (`os.tmpdir()`). The request file holds the connection settings, **for an encrypted file including its password**, and the output holds the rows read. They are deleted after every run, also when it fails or times out. If your process is killed during a run they can stay behind; the package does not clean up files of earlier runs. Use a temporary folder that other users cannot read. A file that cannot be deleted gives one diagnostic line (`delete temporary files failed`) and does not change the result.
- **`delAll` with a condition reads first and deletes afterwards.** The condition is evaluated on the rows as they were when they were read, and the rows found are then deleted by primary key. A row that another process changes in between is deleted even if it no longer matches the condition, and a row added in between is not.

### `insert` of several rows, and writing from several processes

`insert` with several rows is all or nothing. Rows whose primary key already exists are skipped; the others are written in one transaction. If one of them fails for any other reason (another unique index, a value that does not fit the column), the call rejects and none of them is written. Which keys are equal is decided by Jet (letter case, trailing spaces and width are ignored), also within the batch: the first of them is written. The same object may occur more than once in a batch; each occurrence is copied and counts as a row of its own. When another process inserts one of the keys first, the package checks the existing keys again and repeats the transaction; after five attempts in a row that bring no progress it rejects with Jet's error, and nothing is written.

**Locks.** Jet locks parts of the file while a transaction runs. A write that meets a lock of another process has not taken effect (a transaction is undone), so `insert`, `insertBulk`, `save`, `del` and `delAll` wait and repeat it; `save` and `del` repeat only the rows that met the lock. Rows of one batch with the same primary key take effect in the order of the input: a later one waits for an earlier one that met a lock, so the final content and the result of each row are the same as without the lock. Whether `save` has to write a row is decided from the content read before the batch is written, with or without a lock; a row whose key occurs earlier in the batch, in a row that is written, is always written, so the last one stays. The pauses grow from 0.1 to 3 seconds. The wait ends after `opt.queryTimeoutMs`, counted within one call from the first lock it meets; the limit is for the waiting, the last attempt starts when it is reached (a little later on a busy system). Then the last answer of Jet stands (`Could not update; currently locked.` and the like): `insert`, `insertBulk` and `delAll` reject, `save` and `del` give it as the `err` of the rows concerned. A write that ended with `query timeout`, or whose answer is missing, is not repeated.

While one operation waits, the other operations of the same process wait behind it, in order: with `opt.useStable` (the default) all instances share one queue. Split very large batches so that locks are not held for long, and set a lower `opt.queryTimeoutMs` if you would rather have the error early.

**The executable fails as a whole** (it can not read its request, for example) and gives no result for any row: every function rejects with the reason it gave and emits one `error` event, `save` and `del` included.

### What you give is copied, and what counts as a row

- **The moment of the call counts.** `data`, `find` and the key of `selectByPk` are read and copied when you call the function, also when the call then waits in the queue; of `option` the first level is copied, and `option.instance` is used as it is. You may change, clear or reuse all of it as soon as the function has returned its promise. Bytes that cannot be read are refused, with `invalid data: must be a readable value`: their `ArrayBuffer` has been transferred away, or it has been resized and no longer holds the part that a typed array, `Buffer` or `DataView` covers.
- **A row is an object**: a plain object, a class instance or an object without a prototype. Only its own, enumerable fields are checked and written. Accessors that it, or an object inside it, inherits from a prototype are not called (`constructor` and `Symbol.toStringTag` of an object inside a row are the exception: they are read while it is copied). The rows that a listener of `change` or `error` receives have no prototype of yours: such an accessor reads as `undefined`. Whether a value is an array is decided by `Array.isArray` alone, so an object with a `Symbol.toStringTag` of its own is one row.
- **Built-in objects are not rows**, also when you have put fields of your own on them: `Date`, `Map`, `Error`, `Blob`, `File`, `URL`, `DOMException` and so on, and instances of classes that extend them. Give the fields as a plain object: `insert({ ...v })`. Given on its own and not in an array, such an object is "no data": nothing is written and there is no error.
- **`insert`, `insertBulk` and `save` refuse a batch with an item that is not a row** (`null`, a number, a string, an array, a `Date`, a `Map`, a `Blob`, a function): the call rejects with `invalid data[<index>]: must be an object` (the lowest index), emits one `error` event and writes nothing, whatever `opt.autoGenPk` is. `del` answers `ok: 0` for such an item. `[]`, `[null]`, `['']`, `[NaN]` and `[[]]` are "no data", as is a value that is not an array and not a row.
- **Objects, arrays, functions and symbols are not stored**, in any column but a binary one: there is no form in which Jet could give them back. This holds for columns declared as `JSON`, too: Jet has no such type, the column holds text. Write `JSON.stringify(value)`, and read it back with `JSON.parse`. `insert` and `insertBulk` reject and write nothing; `save` gives `ok: 0` with the message as `err` for that row and goes on with the others. The message is `invalid data: an object can not be stored at [data[<k>].<column>]`, or `an array`, `a function`, `a symbol` in place of `an object`. It is decided before the executable is started; only for a column declared as binary that holds text in Jet, the type of the column is looked up first.
  - Dates, and the wrappers `new String(…)`, `new Number(…)`, `new Boolean(…)` are not affected.
  - An object that has a text of its own (a `toString` other than the one of `Object.prototype`, or a `Symbol.toPrimitive`: `URL`, `RegExp`, `Error`, a decimal number of a library) is refused in a text column as well; give the text yourself (`url.href`, `String(value)`). In a number, date or yes/no column Jet converts the text to the type of the column, or refuses it: a decimal number `1.25` is stored as `1.25` in a `DOUBLE` column.
  - A key that is not a column of the table is not written, and its value is not checked.
- **Numbers that Jet cannot store**: `NaN`, `Infinity` and `-Infinity` in a number column are stored as `NULL`, without an error. Check for them before you write when the difference matters. In a `find` they are refused.
- **`opt.storage` must not contain a semicolon**, neither in the path you give nor in the working directory that a relative path starts from: the constructor throws `invalid opt.storage: must not contain a semicolon`.
- **`opt.storage` must consist of characters that the system code page of the computer can represent** (the "language for non-Unicode programs" of Windows), in the path you give and in the working directory that a relative path starts from. For example, `é` is not in code page 950. The constructor does not check this: with any other character the file cannot be created, or it is created under a name in which a similar character takes its place.

### Events `change` and `error`

- `change` is emitted after the operation as a whole has succeeded, also when it changed no row (the key exists already, nothing matched, the content is the same). Look at `res` for the numbers: `nInserted`, `nModified`, `nDeleted`.
- Every listener is called, also when another one fails. A listener that throws, or whose promise rejects, does not change the result of the call and does not become an unhandled rejection: one diagnostic line is written for each failure (`change handler threw`, `error handler threw`, see [Diagnostic output](#diagnostic-output-optlogdetail-optfunlog-and-optlogging)).
- The call does not wait for a promise that a listener returns.

### User name and password in `opt.url`

An encrypted file (`opt.useEncryption: true`) has the password `<user name>:<password>`, taken from `opt.url`. Write both **percent-encoded**; they are decoded before use. Without `opt.useEncryption` they are not used, and neither decoded nor checked: `mdb://` is enough.

```alias
let url = `mdb://${encodeURIComponent(username)}:${encodeURIComponent(password)}`
```

The constructor throws `invalid username or password in opt.url` when

- a part cannot be decoded (a lone `%`), or holds NUL or a lone surrogate after decoding;
- the text after `mdb://` holds an `@` or a `://` that is **not** encoded: the rest would be cut off without a word. Write `%40` and `%3A%2F%2F`;
- the decoded `<user name>:<password>` contains a `;`, begins or ends with white space, or begins with a quotation mark (`"` or `'`), encoded or not. Jet cuts it off at the `;`, drops the white space and takes the quotation mark as the start of a quoted value, so the file would get another password than the one you gave, and a different password could open it. Choose another password;
- the decoded `<user name>:<password>` ends with a quotation mark, or contains a control character other than a tab or a line break. The file could be created, but nothing could open it afterwards. Choose another password.

Everything else works when it is encoded: `@`, `:`, `/`, `%`, non-ASCII characters, spaces and quotation marks inside, and `=` except as the first character of the user name (the file can not be created then). Names and passwords of this kind without `%` that worked before do not change.

Jet itself limits the length of a database password. The user name, the colon and the password count together: 20 characters worked in our tests and 21 did not. When `createStorage` can not create the file it rejects with a general message of the system that does not name the reason. Check first that the folder exists, that the file name is valid and not too long, and that the password is not longer than 20 characters.

### Diagnostic output: `opt.logDetail`, `opt.funLog` and `opt.logging`

Everything this package prints, and every error value it hands back, goes through the **shared diagnostic module of [wsemi](https://github.com/yuda-lyu/wsemi)** (`getDiag`, `getDiagSecrets`, `maskDiagUrl`; their JSDoc and wsemi's rule R-DIAG-01 are the reference for the options and the masking rules). This package only declares what is secret to it — `opt.url`, the user name, the password and `user:password` (the password of an encrypted file), and the path of the mdb file (in the form you gave, normalized and absolute) —, the named pattern `mdbUrl` (whatever follows `mdb://` in a text is masked, whoever's it is) and the keys of its summaries.

By default the console gets only a fixed label and a short summary that holds **no data value, no primary key, no user identity, no error text of the back end and no path** — the console of a service is often collected by a log system, and a row's primary key (a user id or e-mail in downstream systems) or the text of an error must not end up there by accident. Credentials and the mdb path are replaced by `***` in every detailed form below as well.

| Option | Default | Effect |
|---|---|---|
| `opt.logDetail` | `false` | `true` prints `(label, detail)`: the masked detail (the error a subscriber threw, the full SQL of `opt.logging`, the generated file path and the save error of `genModelsByTabs`). It can show data values and ids: **for debugging only**. Anything other than `true` is ignored. |
| `opt.funLog` | none | A function `(label, safe, detail)`. When given, diagnostic output goes **only** to it, the console is not written (`logDetail` has no effect then). `label` is the fixed label, `safe` the summary (may be `undefined`), `detail` the masked detail (the argument is absent when there is none). `detail` is a bounded **copy** made by wsemi's `maskDiagCopy` (see its JSDoc for what is copied and what becomes a marker); no getter of yours is run to build it. Anything but a function is ignored; a function that throws, or returns a promise that rejects, never affects the operation. |
| `opt.logging` | `false` | `true` records the SQL that the in-memory filter table runs when a `find` is evaluated (`select` and `delAll` with conditions; the statements sent to the Jet engine are never logged). By default only the kind of statement is printed (`sql { stmt: 'SELECT' }`); the full SQL needs `logDetail` or `funLog`. |

Like every other option, these are read once when the instance is constructed (changing your object afterwards has no effect) and an option of the wrong type is ignored (`logDetail` must be `true`, `funLog` a function). Unlike the other options, a getter of `logDetail` or `funLog` that throws does not make the constructor throw: the option is treated as not given, because the diagnostic output must never make a call fail.

| Label | Summary (`safe`) |
|---|---|
| `change handler threw`, `error handler threw` (a `change` or `error` subscriber threw, or the promise it returned rejected) | `{ mode, errType[, errCode] }` |
| `sequelize close failed` (the in-memory helper of a finished operation could not be closed; the result does not change) | `{ mode, errType[, errCode] }` |
| `delete temporary files failed` (no detail is given, since the text would only hold paths) | `{ errType[, errCode] }` |
| `sql` (`opt.logging: true`) | `{ stmt }` |
| `generate file:`, `save file catch` (`genModelsByTabs`) | `{ name, type[, errType, errCode] }` |

`errType` is the class of a built-in error (`Error`, `TypeError`, …; any other class shows as `Error`), `errCode` a system or Node code (`ENOENT`, `ERR_…`) when there is one.

**Errors handed back to you.** A rejected promise, the message of an `error` event and the `err` of a per-row result carry, when they come from outside this package (the text of the Jet engine, a failure to get or run `connMDB.exe`, sequelize, a getter or `toString` of your data), only what wsemi's `maskDiagErr` lets through: **credentials are masked** (the connection string, a password of at least 4 characters, `user:password`, whatever follows `mdb://`), a user name on its own and the mdb path are kept (Jet's own message about a missing file still names it). When something was masked you get a copy (same class, `instanceof` holds, other properties kept); otherwise the very same value. The package's own fixed messages (`invalid find: …`, `invalid id: …`, `invalid data …`, `can not import model: …`) are returned unchanged even when the password happens to be part of them — blanking it out of a fixed text would reveal the password by what is missing. (In `can not import model: <table>, failed to load <file>: <reason>` the reason comes from the model file and is masked.) Where a text is needed (the message of an `error` event and the `err` of a per-row result), an error that carries no message at all is reported as `unknown error`; a rejected promise hands back the error value itself.

**SQL records carry values.** To evaluate a `find`, the package copies the rows read from Jet into a throw-away in-memory table (`INSERT INTO users (id, name, …) VALUES ('a@b.c', …)`) and puts the condition values into its `WHERE`, so the full SQL contains primary keys and column values of **every row of the table**. That is why the full SQL is available only when you ask for it twice (`logging: true` together with `logDetail: true` or `funLog`), and why it is meant for debugging, not for production.

What is printed by default:

| Where | Before (1.0.42 and earlier) | Now |
|---|---|---|
| a `change` or `error` subscriber throws | `console.log(err)`: the whole error, including whatever the subscriber put in its message | `change handler threw { mode: 'insert', errType: 'Error' }` (or `error handler threw …`) — the operation, the error class, and a system code (`ENOENT`) when there is one |
| `opt.logging: true` | sequelize wrote the full SQL of the in-memory filter table with `console.log` (all rows' values and the condition values), and warned `SEQUELIZE0002` about `logging: true` | `sql { stmt: 'SELECT' }` per statement |
| the constructor throws for an invalid `opt.url` | `…, opt.url[mdb://user:password]` (the password in the message) | `…, opt.url[mdb://***]`, or `opt.url[***]` for any other scheme (same prefix, same `Error`; see the breaking changes below) |
| `genModelsByTabs` | `generate file:  <path>`, `save file catch <error>` | `generate file: { name: 'users', type: 'js' }`, `save file catch { name: 'users', type: 'js', errType: 'Error', errCode: 'EISDIR' }` — the exit of the instance (a wsemi `getDiag` instance) is handed to `w-orm-reladb` (1.1.18 or later, the lower bound of this package's dependency: its `genModelsByTabs` takes such an instance as the fourth argument), so `logDetail` and `funLog` apply to it as well |

```alias
// production: only labels and summaries on the console
let w = WOrmMdb({ url, storage })

// debugging: (label, detail) on the console, credentials and the mdb path still masked
let wd = WOrmMdb({ url, storage, logging: true, logDetail: true })

// forward everything to your own logger, masking what you must
let wf = WOrmMdb({
    url,
    storage,
    logging: true,
    funLog: (label, safe, detail) => {
        logger.info({ label, safe }) // safe holds no personal data
        // `detail` has full text, keys and values: mask it before it leaves your process
    },
})
```

### Breaking changes: diagnostic output

When the single diagnostic exit was introduced (after 1.0.42) only what is printed changed: the values a function resolves or rejects with, their timing, and the `change` and `error` events stayed the same. The move to the shared module of wsemi (the block at the end of this section) also masks credentials in the error values that are handed back.

- The detailed console output listed above is now opt-in (`opt.logDetail`).
- `opt.logging: true` no longer prints the SQL text by default: **to see the full SQL add `logDetail: true`, or read it from `funLog`**. By itself `logging: true` now prints only the kind of statement. It is passed to sequelize as a function, so the sequelize warning `SEQUELIZE0002` about `logging: true` is gone as well.

  ```alias
  // before (1.0.42 and earlier): full SQL on the console, ids and column values of all rows included
  WOrmMdb({ url, storage, logging: true })

  // now: the same output, asked for explicitly (credentials in it are masked)
  WOrmMdb({ url, storage, logging: true, logDetail: true })
  // or receive it yourself: funLog('sql', { stmt: 'SELECT' }, 'Executing (default): SELECT …')
  WOrmMdb({ url, storage, logging: true, funLog: (label, safe, detail) => { /* … */ } })
  ```
- The constructor still throws an `Error` for an invalid `opt.url`, with the same message prefix as before (`no dialect in opt.url`, `dialect[…] is not mdb`, `invalid username or password in opt.url`, `invalid username in opt.url`, `invalid password in opt.url`), but the quoted `opt.url[…]` no longer carries the user name or the password (the message goes to stderr when nothing catches it). Whatever follows `://` is never shown: the value appears as `<scheme>://***` (`mdb://user:password` as `mdb://***`, `mdb://user:pa@ss@x` as `mdb://***`). This package's connection string has no host part (the parser takes what precedes the first `@` as `user:password` and ignores the rest), and a user name or password may itself contain `@` or `:`, so the text after an `@` can be the tail of the password — unlike the connection strings of the SQL back ends of `w-orm-reladb`, where the host after the last `@` is quoted. Without `://` the whole value is `***`; a scheme that is not a plain identifier is `***` (since the move to wsemi any scheme other than `mdb` is `***`, see the end of this section). In `dialect[…] is not mdb` the dialect is shown only when the value has `://` and what stands in front of it is a known dialect name — `mdb`, `mssql`, `sqlite`, `mysql`, `mariadb` or `postgres`, in any letter case, shown in lower case (`dialect[postgres] is not mdb`) — otherwise it is `***`: an unknown dialect, a word that only looks like a scheme (it may be a password typed in front of `://`), a value without `://` (the whole `opt.url`, which may be only a password) and a value that is not a string. Example: `dialect[***] is not mdb, opt.url[***]`.
- The summary may name the operation (`mode`) and the error class and machine code (`errType`, `errCode`): program identifiers that are also part of the reject messages. A user name on its own is masked only when it has at least 3 characters (shorter ones would blot out unrelated text); `user:password` and the connection string are always masked. A password of one or two characters is masked everywhere it occurs and so blots out those letters in the details (and in the summary). The default `opt.url` `mdb://username:password` is a placeholder, and the words `username` and `password` are masked in the details like any other credential. (Which classes and codes the summary names was narrowed with the move to wsemi, see the end of this section.)
- Not covered: sequelize may print a few fixed warnings of its own (they carry no row data, and `funLog` cannot reach them); and credentials that are not this instance's own (for example another URL inside an error text) are only masked on a best-effort basis — `mdb://…` is masked up to the next space or quote, other URLs as wsemi's `maskDiagText` recognises them.

**Shared diagnostic module of wsemi (this release).** The package's own masking code was removed; the exit, the masking and the summaries are now those of wsemi (1.9.31 or later), see [Diagnostic output](#diagnostic-output-optlogdetail-optfunlog-and-optlogging). What changes for you:

- **Error values are masked.** A rejected promise, the message of an `error` event and the `err` of a per-row result of `save` / `del` no longer carry credentials that came from outside (the Jet engine, `connMDB.exe`, sequelize, your getters): they are masked as described under *Errors handed back to you*; an `Error` is then a copy of the same class with the masked message. `init()` returns its `err` masked the same way. Before, these were returned as they came. A lone user name and the mdb path are not masked, the package's own fixed messages are unchanged, and values without credentials are returned as before.
- **`logDetail: true` prints `(label, detail)`.** Before, the error a subscriber threw and the SQL were printed bare; now the label comes first, for example `console.log('change handler threw', <masked copy of the error>)` and `console.log('sql', 'Executing (default): SELECT …')`. The mdb path is masked in the detail too, as is the path an error carries (`save file catch … open '***'`).
- **`opt.url[…]` in the constructor's message keeps only the scheme `mdb`.** `mdb://…` (any letter case) shows as `mdb://***`; any other scheme shows as `***` (`oracle://…` was `oracle://***`, `://…` was `://***`), so a password typed in the scheme position is not shown either. The prefix `dialect[…] is not mdb` is unchanged, but the dialect inside the brackets is now shown only when it is a known dialect name (`mdb`, `mssql`, `sqlite`, `mysql`, `mariadb`, `postgres`; any letter case, shown in lower case: `MSSQL://…` gives `dialect[mssql] is not mdb, opt.url[***]`). Anything else is `***`: `oracle://…` (was `dialect[oracle]`), a word that only looks like a scheme such as `myPasswordXYZ://h` (was shown as it was), a value without `://`, a value that is not a string (`dialect[***] is not mdb, opt.url[***]`).
- **Summaries.** `errType` names only built-in error classes (a class of your own shows as `Error`); `errCode` lists only system and Node codes (an integer such as a Jet error number is no longer listed). The summary keys are limited to `stmt`, `mode`, `name`, `type`, `errType`, `errCode`, and the label and the summary are no longer text-masked (they are fixed identifiers of this package).
- **Detail copies** follow wsemi's `maskDiagCopy` (for example `Map` and `Set` keep their type; the limits are wsemi's).
- **Dependencies**: `wsemi` 1.9.31 or later, `w-orm-reladb` 1.1.94 or later (its `genModelsByTabs` takes this package's wsemi `getDiag` instance, and its `importModels` is the one this package uses).

### Breaking changes: all or nothing `insert`, time limit, own fields only (versions after 1.0.124)

| What | Before | Now | What to do |
|---|---|---|---|
| `insert` of several rows, one of which fails (another unique index, a value that does not fit the column) | the rows before the failure stayed | the call rejects and nothing is written | drop clean-up code; split very large batches |
| `insert` of several rows when the primary key type in the model differs from the column type in the table | a key that already existed could still be skipped | the check for existing keys is refused by Jet as a type mismatch, so the call rejects | declare the primary key in the model with the type of the column |
| a write meets a lock that another process holds | it failed after a few seconds (`insert`, `insertBulk`, `delAll` rejected, `save` and `del` gave `ok: 0`) | it waits and repeats what has not taken effect, up to `opt.queryTimeoutMs`; other operations of the same process wait behind it | lower `opt.queryTimeoutMs` if you want the error early |
| the executable fails as a whole, without a result for any row | `save` and `del` resolved with `can not read data` / `can not delete data` for every row, and emitted `change` | they reject with the reason, one `error` event, no `change`, like the other functions | handle the rejection |
| `insert` or `insertBulk` of a very large batch, or any operation that takes longer than five minutes per start of the executable | ran without a limit | rejects with `query timeout` (`code: 'TIMEOUT'`); the write may or may not have taken effect | raise `opt.queryTimeoutMs`; query before repeating |
| the rows of a query cannot be read completely, or are not valid | no rows were returned, as if nothing had been found (`selectByPk` answered `null`) | the call rejects with `can not read query results of connMDB.exe` | handle the rejection |
| the result file of the executable is there but cannot be read, or does not hold what the executable writes | reported as `connMDB.exe did not produce result file` | `can not read result file of connMDB.exe` | query before repeating a write |
| a row with inherited fields, class getters or a `toJSON` | inherited fields and class getters were written | only own enumerable fields are written, the same in `insert`, `insertBulk` and `save` | copy the fields onto the object |
| an array whose only element is an object without own enumerable fields (`[{}]`, a class instance that has only getters) | taken as "no data" | a row without a primary key, as in a longer array: a key is generated and the row is written, or the call rejects (`autoGenPk: false`); `del` answers `ok: 0` for it. The object passed alone, without the array, is still "no data" | drop empty rows before the call |
| the same object more than once in a batch (`[row, row]`) | rejected with a `TypeError` | each occurrence counts as a row of its own: `insert` writes the first and skips the others, `insertBulk` rejects on the key conflict | none |
| `save` with a field whose value is `undefined` | counted as a change: `nModified: 1` although all the other fields were the same | `undefined` counts as not given: the column keeps its value and is not compared, `nModified` is `0` and nothing is written | none |
| the model has a column whose name differs from `opt.pk` only in letter case | the column was written like any other, and because Jet ignores the letter case of names this changed the primary key | every function rejects with `invalid model [<table>]: a column name differs from pk column [<pk>] only in letter case` | use the same letter case in the model and in `opt.pk`, once |
| an `option` that cannot be read, together with an empty `data` | not noticed, the empty result was returned | rejected like with rows (`invalid option…: must be a readable value`, one `error` event) | none |
| `option.autoInsert` of `save` that is not a boolean (`null`, `0`, `''`) | treated as `false` | the default `true` | pass `false` |
| a `%` in the user name or the password of `opt.url`, with `opt.useEncryption` | used as written | both are percent-decoded; one that cannot be decoded makes the constructor throw `invalid username or password in opt.url` | write `%` as `%25` |
| an `@` or a second `://` in `opt.url` that is not encoded, with `opt.useEncryption` | the text after it was ignored, so the file had a shorter password than the one written | the constructor throws `invalid username or password in opt.url` | write `%40` and `%3A%2F%2F`; to open a file made before, give the part that was used |
| `<user name>:<password>` with a `;`, with white space at its beginning or end, or beginning with a quotation mark, with `opt.useEncryption` | the file got a password without that part, and could be opened with a different one; with a leading quotation mark it could not be created | the constructor throws `invalid username or password in opt.url` | choose another password; to open a file made before, give the password without that part |
| `<user name>:<password>` that ends with a quotation mark or contains a control character other than a tab or a line break, with `opt.useEncryption` | `createStorage` answered `created`, but every other call failed because the file could not be opened | the constructor throws `invalid username or password in opt.url` | choose another password and create the file again; a file that `createStorage` made this way is empty |
| `change` listeners that modify the result | the caller received the modified result | listeners receive a copy | return values from your own code |
| closing the in-memory helper fails after an operation | the call rejected, although the data was written | the result does not change; one diagnostic line `sequelize close failed` | read `opt.funLog` if you need to know |
| `createStorage` when `opt.storage` is a folder, or a link to one | answered `existed` | rejects with `invalid opt.storage: must be a file or not exist`, one `error` event | give the path of a file |
| `createStorage` when the state of `opt.storage` cannot be read | taken as "does not exist", and the creation failed | rejects with `can not get state of opt.storage` and the system `code` | check the permissions of the folder |
| the text of an `error` event or of a per-row `err`, for an error without a usable `message` | an empty text, `Error`, `null` or `[object Object]` | the text found inside the error (its cause or its fields), otherwise `unknown error` | do not compare the old texts |

Smaller changes: a model file that exists but cannot be loaded is reported as `can not import model: <table>, failed to load <file>: <reason>` instead of advice to generate it (a missing file keeps its message). An `opt.modelType` other than `'js'` and `'json'` counts as not given, so the message names the `.js` file that is really looked for. Column names and `opt.pk` are never read as a path, so a name with a `.` does not reach into nested objects. Query output of any size can be read. The temporary files of a call are deleted also when the executable had to be ended.

What did **not** change: a primary key that already exists is skipped and never overwritten, duplicate keys inside one batch count once, `returnList` has the length and the order of the input, `insertBulk` rejects on a key conflict, one failed row of `save` or `del` does not stop the others, a single row is inserted with one statement, and `close()` of the object that `init()` gives you still rejects when closing fails.

### Binary columns

A binary column is a column that is binary in Jet (`LONGBINARY`, `IMAGE`, `OLEOBJECT`, `VARBINARY`, `BINARY`) **and** that the model declares as binary: `DataTypes.BLOB`, `STRING.BINARY`, `CHAR.BINARY`, or a type written as text whose name contains `blob`, `binary` or `image`.

```js
//model: content: { type: DataTypes.BLOB }
await wo.insert({ id: 'a', content: Buffer.from([0, 255, 1]) })
let row = await wo.selectByPk('a')
// row.content => <Buffer 00 ff 01>
```

| Value | In a binary column | In any other column |
|---|---|---|
| `Buffer`, a typed array, `DataView`, `ArrayBuffer`, `SharedArrayBuffer` | exactly the bytes it covers are stored | fails: `invalid data: bytes can not be stored at [data[<k>].<column>]` |
| a string | its UTF-8 bytes | as before |
| an array of finite numbers | the lowest 8 bits of each element | fails: `invalid data: an array can not be stored at [data[<k>].<column>]` |
| `null` | `NULL` | as before |
| `Blob`, `File` | fails: `invalid data: a Blob can not be stored at [data[<k>].<column>]`; read it first: `Buffer.from(await blob.arrayBuffer())` | the same |
| anything else (an object, a number, a boolean, a `Date`, an array with other elements) | fails: `invalid data: only bytes, a string or an array of numbers can be stored at [data[<k>].<column>]` | an object or an array fails (see [What you give is copied, and what counts as a row](#what-you-give-is-copied-and-what-counts-as-a-row)), the others as before |

"Fails" means: `insert` and `insertBulk` reject and write nothing; `save` gives `ok: 0` with the message as `err` for that row and goes on with the others. `select` and `selectByPk` return a `Buffer`. `save` compares the bytes, so saving the same bytes again gives `nModified: 0`. Setters, hooks and default values of the model are not used by this package: the value you pass is the value that is checked and stored, and a column you leave out is empty.

Limits:

- The binary columns of one row hold at most 1500000 bytes together per write, because the length of a Jet statement is limited. More fails with `invalid data: bytes are too long at [data[<k>].<column>], at most 1500000 bytes in one row`; nothing is cut off. A long text in the same row counts towards the length of the statement too; if that makes it too long, Jet refuses the row with its own message.
- Bytes that are longer than the column (21 bytes in a `VARBINARY(20)`) are refused by Jet with its own message, and nothing is cut off. A `BINARY(n)` column has a fixed length: Jet fills shorter values with `00`, and that is what you read back.
- A binary column cannot be used in the `find` of `select` and `delAll`: `invalid find: column type BLOB is not supported at [find.<column>]`. Filter by another column, or filter the rows after `select`.
- A column that is declared as binary but holds text in Jet stays a text column: strings are stored and read as text, bytes are refused. A column that is binary in Jet but declared as something else is not handled: declare it as `BLOB`.
- `insert`, `insertBulk` and `save` start the executable once more when a column declared as binary is given a value. Every row is held in memory as text while it is written, so write large values in small batches.

### Breaking changes: bytes in binary columns (versions after 1.0.125)

| What | Before | Now | What to do |
|---|---|---|---|
| `Buffer` or a string in a binary column | the text of the value was stored, as UTF-16LE | the bytes are stored; a string is stored as UTF-8 | write old rows again, see below |
| a typed array or an array of numbers in a binary column | the text `1,2,3` was stored, as UTF-16LE | the bytes are stored | the same |
| `ArrayBuffer`, `SharedArrayBuffer`, `DataView`, `Blob` or an object in a binary column | a text such as `[object ArrayBuffer]` was stored | the bytes are stored; a `Blob` or an object fails | write the rows again from the source |
| a number, a boolean or a `Date` in a binary column | the internal bytes of Jet for that value were stored | fails | convert it to bytes or to a string yourself |
| bytes or a `Blob` in a column that is not binary | the text of the value was stored, converted by Jet to the type of the column (`new Uint8Array([1, 2, 3])` became the number `123`), or Jet refused it | fails | declare the column as binary, or convert the value |
| reading a binary column | a base64 string | a `Buffer` | remove your `Buffer.from(value, 'base64')` |
| `find` with a `STRING.BINARY` or `CHAR.BINARY` column that is binary in Jet | compared with the base64 string | rejects | filter by another column |

**Old rows are not converted.** Nothing in the file tells them apart from other bytes, so you have to know which rows were written by version 1.0.125 or older, and what kind of value was given. Bytes that another program wrote are not affected and must not be converted. Make a copy of the file, then convert each old row once:

```js
//olds: the rows written by version 1.0.125 or older and what was given then:
//'text' for a string or a Buffer, Uint8Array for an array of numbers, otherwise the class of the typed array
let olds = [
    { id: 'a', kind: 'text' },
    { id: 'b', kind: Uint8Array },
    { id: 'c', kind: Uint16Array },
]

//b: the Buffer read by the new version
let fromOld = (b, kind) => {
    let s = b.toString('utf16le')
    if (b.length % 2 !== 0 || s.includes('\uFFFD') || s.startsWith('[object ')) {
        return null //not written as text by the old version, or the original bytes are lost
    }
    if (kind === 'text') {
        return Buffer.from(s, 'utf8')
    }
    let toNum = kind.name.startsWith('Big') ? BigInt : Number
    let v = kind.from(s === '' ? [] : s.split(','), toNum)
    return Buffer.from(v.buffer)
}

for (let { id, kind } of olds) {
    let row = await wo.selectByPk(id)
    let b = row === null || row.content === null ? null : fromOld(row.content, kind)
    if (b !== null) {
        await wo.save({ id, content: b })
    }
}
```

A `Buffer` that did not hold UTF-8 text (an image, a compressed file) cannot be restored: the bytes were replaced when it was turned into text. `fromOld` answers `null` for it; store it again from the source. In a `BINARY(n)` column Jet filled the old text with `00`, so remove the `\u0000` characters at the end of `s` first. Do not run this on all rows of a table that also has rows written by a newer version or by another program, and do not run it twice on the same row: `fromOld` cannot tell them apart and would change their bytes.

### Breaking changes: invalid `opt`, `url`, `db`, `cl`, `storage` and `fdModels` (versions after 1.0.127)

There is no transition period and no option for the old behavior. A refusal happens in the constructor, before any file or folder is touched and before the executable is started. The message never contains the value.

| What | Before | Now | What to do |
|---|---|---|---|
| `opt.url`, `opt.db`, `opt.cl`, `opt.storage` or `opt.fdModels` that is given but is not a string with content: an empty string (for example from an environment variable that is set but empty), a number, a `URL` object, a `String` wrapper, an array | ignored, and the default (`mdb://username:password`, `worm`, `test`, `./worm.mdb`, `./models`) was used: the rows went to a file nobody had asked for, without any message | the constructor throws `invalid opt.<name>: must be a non-empty string`; `undefined` and `null` still mean "not given" and use the default | pass a string, or leave the option out to use the default. Rows written before with an invalid `opt.storage` are in `./worm.mdb` of the working directory |
| an `opt` that is not an object: a string, a number, an array, a `Map`, a `Date` | a string, a number or a function threw a `TypeError` (`invalid opt: not an object`); an array, a `Map` or a `Date` was accepted and every default was used | the constructor throws an `Error`, `invalid opt: must be an object`. Class instances and objects without a prototype are accepted as before | pass `{ url, storage, cl }` |
| `null` as `opt` | a `TypeError` | every default is used, as with `undefined` | none |
| a segment of `opt.storage` or `opt.fdModels` that ends with a dot (`k.`, `a./k.mdb`) | accepted. Windows drops the dot when the mdb file is opened, so `opt.storage: 'k.'` led to the same file as `'k'`; a model folder with such a name could not be created by `genModelsByTabs` | the constructor throws `invalid opt.<name>: must not end with a dot`. The segments `.` and `..` are accepted as before | use a name that does not end with a dot. What was written under `k.` is in `k` |
| an `opt.storage` whose last segment (the file name) ends with a space (`k `, `a/k.mdb `) | accepted. Windows drops the space when the mdb file is opened, so it led to the same file as the name without the space | the constructor throws `invalid opt.storage: must not end with a space`. A space at the end of a folder name (`a /k.mdb`) is accepted as before | use a file name that does not end with a space. What was written under `k ` is in `k` |
| `opt.fdModels` with a lone surrogate | accepted; two different names could lead to the same folder | the constructor throws `invalid opt.fdModels: string contains lone surrogate`, as for the other keys | use a well formed name |
| `genModelsByTabs(fd, …)`: an `fd` that is given but would be refused as `opt.fdModels` | an `fd` that is not a string with content was ignored, and the model files were written to `./models` | throws the same message with `fd` in place of `opt.fdModels`, for example `invalid fd: must be a non-empty string`, and writes nothing; `undefined` and `null` still mean `./models` | pass a string, or leave it out |
| a model type written as text that contains `blob`, `binary` or `image` only inside quotation marks (`"TEXT DEFAULT 'image'"`, `"ENUM('image')"`), on a column that is binary in Jet | counted as a declaration of a binary column: bytes could be stored and were read back as a `Buffer` | only the name of the type counts, so the column is not declared as binary: bytes are refused, and what is in the column is read back as base64 text. Text columns with such a type behave as before | declare the column as `DataTypes.BLOB`; the mdb file needs no change |

What did **not** change: every valid setting, the other options (`modelType`, `pk`, `autoGenPk`, `useStable`, `useEncryption`, `logging` and so on: a readable value of the wrong type still falls back to the default), and the messages for an `opt.url` that cannot be parsed. On Windows `opt.storage` names that differ only in letter case still lead to the same file; the constructor does not check this.

### Breaking changes: listeners, arguments, items that are not objects, paths (versions after 1.0.129)

There is no transition period and no option for the old behavior.

| What | Before | Now | What to do |
|---|---|---|---|
| `change` and `error` listeners | called in turn until one of them threw | every listener is called; one that throws, or whose promise rejects, gives one diagnostic line and changes nothing else | remove work-arounds |
| changing `find`, `option` or the object given as a key directly after the call | the changed content could be used, when the call waited in the queue | what you gave at the moment of the call is used, as for `data` | set everything before the call |
| an item that is not an object (`null`, a number, a string, an array, a `Date`, a `Map`, a function) in the array given to `insert`, `insertBulk` or `save` | an error of the JavaScript engine, or a row with nothing but a generated key; in `save` the other rows were written; with `opt.autoGenPk: false` the message was `invalid data[<index>].<pk>, autoGenPk is false` | the call rejects before anything is written, with `invalid data[<index>]: must be an object` | filter the array first. `[]` and `[null]` are still "no data" |
| `[[]]`, and a single function as `data` | written as a row with nothing but a generated key | "no data" | none |
| a single object whose `Symbol.toStringTag` is `Array` | treated as an array | one row | none |
| an accessor that an object inside a row inherits (a `get` of a class, for example) | it was read by the checks | it is not called | give the value as an own field when it has to be checked and stored |
| a row that has an own field with the name of an accessor or of a read-only property of its prototype | the field could be lost, or the call rejected with `invalid data: must be a readable value` | the own field is stored | none |
| a row whose prototype is a `Proxy` with a throwing `ownKeys` or `getPrototypeOf` trap | the call could be rejected with `invalid data: must be a readable value` or with the text of the trap's own error | the traps are not triggered; the own fields are used | none |
| an `ArrayBuffer` or a `SharedArrayBuffer` from another realm (`vm`, `jest`) | taken as an ordinary object | the same result as for a value of this realm: stored in a binary column, refused in any other | none |
| `save` of several rows whose keys Jet takes as the same (`'a'` and `'a😀'`, `'æ'` and `'ae'`), when the last one has the content that was there before the call | the last row could be taken as unchanged, so an earlier one stayed | the last row stays, however the key is written | none |
| an `opt.storage` with a semicolon in its absolute path | every function failed to open the file, and `createStorage` could not create it | the constructor throws `invalid opt.storage: must not contain a semicolon` | use a path without a semicolon |
| a relative `opt.fdModels` | resolved at each call | resolved once, by the constructor, as `opt.storage` | give an absolute path when you change the working directory before you create the object |
| an `opt.url` of `mdb://` without `opt.useEncryption` | the constructor threw `invalid username or password in opt.url` | accepted | none |
| a `js` model file that is rewritten while the process runs | the first version was used until the process ended | the file is loaded again when its content has changed, as a `json` file always was. Files that the model file loads with `require` are not watched | none |

What did **not** change: the names, the arguments and the results of the functions, the names and the arguments of the events, the diagnostic labels, `[]` and `[null]` as "no data", and the `ok: 0` of `del` for an item without a key.

### Breaking changes: built-in objects as rows, bytes that cannot be read (versions after 1.0.130)

Plain objects, instances of your own classes, dates and bytes give the same results as before. There is no transition period and no option for the old behavior.

| What | Before | Now | What to do |
|---|---|---|---|
| a `Blob`, `File`, `URL`, `URLSearchParams` or `AbortSignal` with fields of your own, an instance of a class that extends one of these, or an `arguments` object, as an item of the array given to `insert`, `insertBulk`, `save` or `del` (a `Map`, a `Date`, an `Error` and a `DOMException` were already refused) | one row with these fields | `insert`, `insertBulk` and `save` reject before anything is written, with `invalid data[<index>]: must be an object`; in `del` that item gives `ok: 0` and the other items are processed | give the fields as a plain object: `insert([{ ...v }])` |
| the same object given on its own, not in an array | one row with these fields | "no data": nothing is written or deleted, and there is no error | the same: `insert({ ...v })` |
| a typed array, `Buffer` or `DataView` whose resizable `ArrayBuffer` has been made too small for it | stored as zero bytes, and for a `DataView` the call rejected with an error of the JavaScript engine; `del` did not look at it | the call rejects, also in `del`, before anything is written or deleted, with `invalid data: must be a readable value` | copy the bytes before you resize the buffer |
| a `Map`, `Set`, array, `Date` or typed array inside a row, whose prototype chain has a `Proxy` with an `ownKeys`, `getPrototypeOf` or `getOwnPropertyDescriptor` trap that throws | the call rejected, for an array and a typed array with the text of that error | the traps are not run; the result is the same as for an ordinary value of that type. A `get` or `has` trap that throws still rejects with `invalid data: must be a readable value` | none |
| a listener of `change` or `error` that reads an accessor which was added to `Object.prototype` from a row that you gave as a class instance | the accessor ran | it reads as `undefined`, as it already did for plain objects | give the value as a field of the row |
| an `opt` that is a `Blob`, `File`, `DOMException` or another built-in object, or an array, `Map` or `Date` that calls itself something else with `Symbol.toStringTag` | it could be accepted, and the defaults were used for the options it does not have | the constructor throws `invalid opt: must be an object` | pass a plain object |

What did **not** change: the names, the arguments and the results of the functions, the events, what is stored for every other value, and everything about `opt.storage` and `opt.fdModels`.

### Breaking changes: objects and arrays as column values (versions after 1.0.131)

There is no transition period and no option for the old behavior. "Fails" means: `insert` and `insertBulk` reject before anything is written, and `save` gives `ok: 0` with the message as `err` for that row and goes on with the others. The message is `invalid data: <what> can not be stored at [data[<k>].<column>]`, where `<what>` is `an object`, `an array`, `a function` or `a symbol`; it never contains the value.

| What | Before | Now | What to do |
|---|---|---|---|
| a plain object, an object without a prototype, a `Map`, a `Set`, a `Promise` or an instance of a class without a `toString` of its own, in a text column or a column declared as `JSON` | the call succeeded, and the text `[object Object]`, `[object Map]` and so on was stored: the content was lost | fails | write `JSON.stringify(value)`; it is read back as text, use `JSON.parse` |
| the same in a number, date or yes/no column | Jet refused it: `Data type mismatch in criteria expression.` (`insert` and `insertBulk` rejected, `save` gave `ok: 0`) | fails with the message above | none |
| an array in a text column or a column declared as `JSON` | the call succeeded, and the elements were stored with commas between them: `[1, 2]` as `1,2`, `[]` as an empty text | fails | the same as for an object |
| an array in a number, date or yes/no column | Jet converted that text when it could: `[1, 2]` became the number `12`, `true`, or the 2nd of January of the current year | fails | give a single value |
| a function or a symbol | its text was stored (`() => 5`, `Symbol(s)`), or Jet refused it | fails | give a value |
| an object with a text of its own (`URL`, `RegExp`, `Error`, a date of moment or dayjs, a decimal number of a library) in a text column or a column declared as `JSON` | the text was stored | fails | convert it yourself: `url.href`, `String(value)`. In a number, date or yes/no column nothing changes |
| `close()` of the object that `init()` gives you, called again while the first call is running or after it failed | resolved at once, as if everything was closed | every call returns the promise of the first call: it settles when closing has finished, and rejects when closing failed | none, or handle the rejection of each call |

**Old rows are not converted.** To find the rows that lost their content:

```js
let rows = await wo.select()

//objects: a text with [object Object], [object Map] and so on
let suspects = rows.filter((r) => Object.values(r).some((v) => typeof v === 'string' && v.includes('[object ')))

//a column that should hold JSON (here: content): every text that JSON.parse refuses, which also finds most of the arrays
let bads = rows.filter((r) => {
    if (r.content === null) {
        return false
    }
    try {
        JSON.parse(r.content)
        return false
    }
    catch (err) {
        return true
    }
})
```

The content of an object cannot be restored from the file: write these rows again from the source. An array of numbers or of texts without commas can be split again (`'1,2'.split(',')`), but nothing in the file tells it apart from a text with commas, and an array with one element (`[12]`, stored as `12`) looks like the element itself.

What did **not** change: what is stored for strings, numbers, booleans, dates, `null`, the wrappers of these, and bytes; and the conditions of `select` and `delAll`, which refuse an object or an array as a value, as before.

## 用法

前置條件:Windows;須先有含 `users` 資料表(欄位 `id`、`name`、`value`)之 mdb 檔,下例以 `./data.mdb` 表示(本套件所附之 `worm_def.mdb` 可複製使用);首次使用會下載外部執行檔(見 External executable 一節,可離線佈署)。實例之方法為 `select(find, option)`、`selectByPk(pk, option)`、`insert(data, option)`、`insertBulk(data, option)`、`save(data, option)`、`del(data, option)`、`delAll(find, option)`、`createStorage()`、`genModelsByTabs(fd, tabs, opt)`、`init()`,並發出 `change`、`error` 事件。

下例用 JSON 格式之 models(`modelType: 'json'`);預設之 `js` 格式為 CommonJS 模組,放在 `package.json` 為 `"type": "module"` 之專案內會載入失敗。

```js
import WOrm from 'w-orm-mdb'

let opt = { url: 'mdb://:', storage: './data.mdb', db: 'worm', cl: 'users', fdModels: './demo-models', modelType: 'json' }
let wo = WOrm(opt)

//依資料表定義產生 ./demo-models/users.json(須與 mdb 內資料表之欄位一致)
wo.genModelsByTabs(opt.fdModels, { users: { id: { type: 'STRING', pk: true }, name: 'TEXT', value: 'DOUBLE' } }, { type: 'json' })
// => generate file: { name: 'users', type: 'json' }

console.log(await wo.insert({ id: 'peter', name: 'Peter', value: 123 }))
// => { n: 1, nInserted: 1, ok: 1 }
console.log(await wo.selectByPk('peter'))
// => { id: 'peter', name: 'Peter', value: 123 }
console.log(await wo.select({ value: { $gt: 100 } }))
// => [ { id: 'peter', name: 'Peter', value: 123 } ]
console.log(await wo.del({ id: 'peter' }))
// => [ { n: 1, nDeleted: 1, ok: 1 } ]
```

#### Example by js settings 
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-orm-mdb/blob/main/g-js.mjs)]
```alias
import fs from 'fs'
import wo from 'w-orm-mdb'


let username = ''
let password = ''
let opt = {
    url: `mdb://${username}:${password}`,
    db: 'worm',
    cl: 'users',
    fdModels: './models',
    // modelType: 'js', //default
    // pk: 'id', //default
    // autoGenPk: true, //default
    storage: './worm.mdb',
}

//因worm.mdb可能被修改, 先刪除再由worm_def.mdb複製一份來用
if (fs.existsSync(opt.storage)) {
    fs.unlinkSync(opt.storage)
}
fs.copyFileSync('./worm_def.mdb', opt.storage)

let rs = [
    {
        id: 'id-peter',
        name: 'peter',
        value: 123,
    },
    {
        id: 'id-rosemary',
        name: 'rosemary',
        value: 123.456,
    },
    {
        id: '',
        name: 'kettle',
        value: 456,
    },
]

let rsm = [
    {
        id: 'id-peter',
        name: 'peter(modify)'
    },
    {
        id: 'id-rosemary',
        name: 'rosemary(modify)'
    },
    {
        id: '',
        name: 'kettle(modify)'
    },
]

async function test() {
    //測試mdb


    //w
    let w = wo(opt)


    //on, change於操作整批成功後發出(含0筆異動; 實際筆數看res), error於整批性錯誤或逐筆失敗時發出
    w.on('change', function(mode, data, res) {
        console.log('change', mode)
    })
    w.on('error', function(mode, data, err) {
        console.log('error', mode, err)
    })


    //delAll
    await w.delAll()
        .then(function(msg) {
            console.log('delAll then', msg)
        })
        .catch(function(msg) {
            console.log('delAll catch', msg)
        })


    //insert, 僅於主鍵不存在時寫入, 已存在者跳過且不覆寫
    await w.insert(rs)
        .then(function(msg) {
            console.log('insert then', msg)
        })
        .catch(function(msg) {
            console.log('insert catch', msg)
        })


    //insert, 主鍵已存在故跳過, nInserted為0而非錯誤
    await w.insert([{ id: 'id-peter', name: 'peter(should be skipped)' }])
        .then(function(msg) {
            console.log('insert existed then', msg)
        })
        .catch(function(msg) {
            console.log('insert existed catch', msg)
        })


    //insert, option.returnList為true時改回傳與輸入等長且保序之逐筆結果, 供得知[是哪幾筆]為新資料
    await w.insert([{ id: 'id-peter', name: 'existed' }, { id: 'id-new', name: 'new', value: 1 }], { returnList: true })
        .then(function(msg) {
            console.log('insert returnList then', msg)
        })
        .catch(function(msg) {
            console.log('insert returnList catch', msg)
        })


    //insertBulk, 全批視為一個單位: 全部插入成功, 或一筆都不寫入
    await w.insertBulk([{ id: 'id-bulk-1', name: 'bulk1', value: 1 }, { id: 'id-bulk-2', name: 'bulk2', value: 2 }])
        .then(function(msg) {
            console.log('insertBulk then', msg)
        })
        .catch(function(msg) {
            console.log('insertBulk catch', msg)
        })


    //insertBulk, 任一筆主鍵已存在即整批reject且不寫入任何一筆
    await w.insertBulk([{ id: 'id-bulk-3', name: 'bulk3' }, { id: 'id-peter', name: 'conflict' }])
        .then(function(msg) {
            console.log('insertBulk conflict then', msg)
        })
        .catch(function(msg) {
            console.log('insertBulk conflict catch', String(msg))
        })
    console.log('insertBulk conflict, id-bulk-3 =', await w.selectByPk('id-bulk-3'))


    //save, 以主鍵為準更新既有數據, 未給之欄位保留
    await w.save(rsm, { autoInsert: false })
        .then(function(msg) {
            console.log('save then', msg)
        })
        .catch(function(msg) {
            console.log('save catch', msg)
        })


    //save, 合併後內容與現值相同則不寫入, nModified為0
    await w.save([{ id: 'id-peter', name: 'peter(modify)' }])
        .then(function(msg) {
            console.log('save same then', msg)
        })
        .catch(function(msg) {
            console.log('save same catch', msg)
        })


    //selectByPk, 由主鍵直讀單筆, 查無則回null
    console.log('selectByPk', await w.selectByPk('id-rosemary'))
    console.log('selectByPk not found', await w.selectByPk('id-not-exist'))


    //select all
    let ss = await w.select()
    console.log('select all', ss)


    //select
    let so = await w.select({ id: 'id-rosemary' })
    console.log('select', so)


    //select by $and, $gt, $lt
    let spa = await w.select({ '$and': [{ value: { '$gt': 123 } }, { value: { '$lt': 200 } }] })
    console.log('select by $and, $gt, $lt', spa)


    //select by $or, $gte, $lte
    let spb = await w.select({ '$or': [{ value: { '$lte': -1 } }, { value: { '$gte': 400 } }] })
    console.log('select by $or, $gte, $lte', spb)


    //select by name, Jet之字串比對不分大小寫(條件僅支援系列白名單, 不支援$regex)
    let sr = await w.select({ name: 'PETER(MODIFY)' })
    console.log('selectNocase', sr)


    //del, 主鍵未命中為正常結果(ok:1), 未帶有效主鍵為該筆失敗(ok:0並附err)
    await w.del([{ id: 'id-peter' }, { id: 'id-not-exist' }, { name: 'no-pk' }])
        .then(function(msg) {
            console.log('del then', msg)
        })
        .catch(function(msg) {
            console.log('del catch', msg)
        })


    //delAll, 依條件刪除, n為實際刪除筆數
    await w.delAll({ value: { '$gte': 400 } })
        .then(function(msg) {
            console.log('delAll by find then', msg)
        })
        .catch(function(msg) {
            console.log('delAll by find catch', msg)
        })


}
test().catch((err) => console.log('err:', err))
// change delAll
// delAll then { n: 0, nDeleted: 0, ok: 1 }
// change insert
// insert then { n: 3, nInserted: 3, ok: 1 }
// change insert
// insert existed then { n: 1, nInserted: 0, ok: 1 } //主鍵已存在故跳過, 屬正常結果
// change insert
// insert returnList then [ { n: 1, nInserted: 0, ok: 1 }, { n: 1, nInserted: 1, ok: 1 } ] //與輸入等長保序
// change insertBulk
// insertBulk then { n: 2, nInserted: 2, ok: 1 }
// error insertBulk The changes you requested to the table were not successful because they would create duplicate values...
// insertBulk conflict catch Error: The changes you requested to the table were not successful because they would create duplicate values...
// insertBulk conflict, id-bulk-3 = null //整批reject且不寫入任何一筆
// change save
// save then [
//   { n: 1, nInserted: 0, nModified: 1, ok: 1 },
//   { n: 1, nInserted: 0, nModified: 1, ok: 1 },
//   { n: 0, nInserted: 0, nModified: 0, ok: 1 } //主鍵不存在且autoInsert為false
// ]
// change save
// save same then [ { n: 1, nInserted: 0, nModified: 0, ok: 1 } ] //合併後內容相同故未寫入
// selectByPk { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 }
// selectByPk not found null
// select all [
//   { id: 'id-peter', name: 'peter(modify)', value: 123 },
//   { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 },
//   { id: '{random id}', name: 'kettle', value: 456 },
//   { id: 'id-new', name: 'new', value: 1 },
//   { id: 'id-bulk-1', name: 'bulk1', value: 1 },
//   { id: 'id-bulk-2', name: 'bulk2', value: 2 }
// ]
// select [ { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 } ]
// select by $and, $gt, $lt [ { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 } ]
// select by $or, $gte, $lte [ { id: '{random id}', name: 'kettle', value: 456 } ]
// selectNocase [ { id: 'id-peter', name: 'peter(modify)', value: 123 } ]
// error del invalid data[2].id
// change del
// del then [
//   { n: 1, nDeleted: 1, ok: 1 },        //主鍵命中並刪除
//   { n: 0, nDeleted: 0, ok: 1 },        //主鍵未命中, 屬正常結果
//   { n: 0, nDeleted: 0, ok: 0, err: 'invalid data[2].id' } //未帶有效主鍵, 屬該筆失敗
// ]
// change delAll
// delAll by find then { n: 1, nDeleted: 1, ok: 1 }
```

#### Example by json settings 
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-orm-mdb/blob/main/g-json.mjs)]
```alias
import fs from 'fs'
import wo from 'w-orm-mdb'


let username = ''
let password = ''
let opt = {
    url: `mdb://${username}:${password}`,
    db: 'worm',
    cl: 'users',
    fdModels: './models',
    modelType: 'json',
    // pk: 'id', //default
    // autoGenPk: true, //default
    storage: './worm.mdb',
}

//因worm.mdb可能被修改, 先刪除再由worm_def.mdb複製一份來用
if (fs.existsSync(opt.storage)) {
    fs.unlinkSync(opt.storage)
}
fs.copyFileSync('./worm_def.mdb', opt.storage)

let rs = [
    {
        id: 'id-peter',
        name: 'peter',
        value: 123,
    },
    {
        id: 'id-rosemary',
        name: 'rosemary',
        value: 123.456,
    },
    {
        id: '',
        name: 'kettle',
        value: 456,
    },
]

let rsm = [
    {
        id: 'id-peter',
        name: 'peter(modify)'
    },
    {
        id: 'id-rosemary',
        name: 'rosemary(modify)'
    },
    {
        id: '',
        name: 'kettle(modify)'
    },
]

async function test() {
    //測試mdb


    //w
    let w = wo(opt)


    //on, change於操作整批成功後發出(含0筆異動; 實際筆數看res), error於整批性錯誤或逐筆失敗時發出
    w.on('change', function(mode, data, res) {
        console.log('change', mode)
    })
    w.on('error', function(mode, data, err) {
        console.log('error', mode, err)
    })


    //delAll
    await w.delAll()
        .then(function(msg) {
            console.log('delAll then', msg)
        })
        .catch(function(msg) {
            console.log('delAll catch', msg)
        })


    //insert, 僅於主鍵不存在時寫入, 已存在者跳過且不覆寫
    await w.insert(rs)
        .then(function(msg) {
            console.log('insert then', msg)
        })
        .catch(function(msg) {
            console.log('insert catch', msg)
        })


    //insert, 主鍵已存在故跳過, nInserted為0而非錯誤
    await w.insert([{ id: 'id-peter', name: 'peter(should be skipped)' }])
        .then(function(msg) {
            console.log('insert existed then', msg)
        })
        .catch(function(msg) {
            console.log('insert existed catch', msg)
        })


    //insert, option.returnList為true時改回傳與輸入等長且保序之逐筆結果, 供得知[是哪幾筆]為新資料
    await w.insert([{ id: 'id-peter', name: 'existed' }, { id: 'id-new', name: 'new', value: 1 }], { returnList: true })
        .then(function(msg) {
            console.log('insert returnList then', msg)
        })
        .catch(function(msg) {
            console.log('insert returnList catch', msg)
        })


    //insertBulk, 全批視為一個單位: 全部插入成功, 或一筆都不寫入
    await w.insertBulk([{ id: 'id-bulk-1', name: 'bulk1', value: 1 }, { id: 'id-bulk-2', name: 'bulk2', value: 2 }])
        .then(function(msg) {
            console.log('insertBulk then', msg)
        })
        .catch(function(msg) {
            console.log('insertBulk catch', msg)
        })


    //insertBulk, 任一筆主鍵已存在即整批reject且不寫入任何一筆
    await w.insertBulk([{ id: 'id-bulk-3', name: 'bulk3' }, { id: 'id-peter', name: 'conflict' }])
        .then(function(msg) {
            console.log('insertBulk conflict then', msg)
        })
        .catch(function(msg) {
            console.log('insertBulk conflict catch', String(msg))
        })
    console.log('insertBulk conflict, id-bulk-3 =', await w.selectByPk('id-bulk-3'))


    //save, 以主鍵為準更新既有數據, 未給之欄位保留
    await w.save(rsm, { autoInsert: false })
        .then(function(msg) {
            console.log('save then', msg)
        })
        .catch(function(msg) {
            console.log('save catch', msg)
        })


    //save, 合併後內容與現值相同則不寫入, nModified為0
    await w.save([{ id: 'id-peter', name: 'peter(modify)' }])
        .then(function(msg) {
            console.log('save same then', msg)
        })
        .catch(function(msg) {
            console.log('save same catch', msg)
        })


    //selectByPk, 由主鍵直讀單筆, 查無則回null
    console.log('selectByPk', await w.selectByPk('id-rosemary'))
    console.log('selectByPk not found', await w.selectByPk('id-not-exist'))


    //select all
    let ss = await w.select()
    console.log('select all', ss)


    //select
    let so = await w.select({ id: 'id-rosemary' })
    console.log('select', so)


    //select by $and, $gt, $lt
    let spa = await w.select({ '$and': [{ value: { '$gt': 123 } }, { value: { '$lt': 200 } }] })
    console.log('select by $and, $gt, $lt', spa)


    //select by $or, $gte, $lte
    let spb = await w.select({ '$or': [{ value: { '$lte': -1 } }, { value: { '$gte': 400 } }] })
    console.log('select by $or, $gte, $lte', spb)


    //select by name, Jet之字串比對不分大小寫(條件僅支援系列白名單, 不支援$regex)
    let sr = await w.select({ name: 'PETER(MODIFY)' })
    console.log('selectNocase', sr)


    //del, 主鍵未命中為正常結果(ok:1), 未帶有效主鍵為該筆失敗(ok:0並附err)
    await w.del([{ id: 'id-peter' }, { id: 'id-not-exist' }, { name: 'no-pk' }])
        .then(function(msg) {
            console.log('del then', msg)
        })
        .catch(function(msg) {
            console.log('del catch', msg)
        })


    //delAll, 依條件刪除, n為實際刪除筆數
    await w.delAll({ value: { '$gte': 400 } })
        .then(function(msg) {
            console.log('delAll by find then', msg)
        })
        .catch(function(msg) {
            console.log('delAll by find catch', msg)
        })


}
test().catch((err) => console.log('err:', err))
// change delAll
// delAll then { n: 0, nDeleted: 0, ok: 1 }
// change insert
// insert then { n: 3, nInserted: 3, ok: 1 }
// change insert
// insert existed then { n: 1, nInserted: 0, ok: 1 } //主鍵已存在故跳過, 屬正常結果
// change insert
// insert returnList then [ { n: 1, nInserted: 0, ok: 1 }, { n: 1, nInserted: 1, ok: 1 } ] //與輸入等長保序
// change insertBulk
// insertBulk then { n: 2, nInserted: 2, ok: 1 }
// error insertBulk The changes you requested to the table were not successful because they would create duplicate values...
// insertBulk conflict catch Error: The changes you requested to the table were not successful because they would create duplicate values...
// insertBulk conflict, id-bulk-3 = null //整批reject且不寫入任何一筆
// change save
// save then [
//   { n: 1, nInserted: 0, nModified: 1, ok: 1 },
//   { n: 1, nInserted: 0, nModified: 1, ok: 1 },
//   { n: 0, nInserted: 0, nModified: 0, ok: 1 } //主鍵不存在且autoInsert為false
// ]
// change save
// save same then [ { n: 1, nInserted: 0, nModified: 0, ok: 1 } ] //合併後內容相同故未寫入
// selectByPk { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 }
// selectByPk not found null
// select all [ //以json格式之models設定, 結果與js格式相同
//   { id: 'id-peter', name: 'peter(modify)', value: 123 },
//   { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 },
//   { id: '{random id}', name: 'kettle', value: 456 },
//   { id: 'id-new', name: 'new', value: 1 },
//   { id: 'id-bulk-1', name: 'bulk1', value: 1 },
//   { id: 'id-bulk-2', name: 'bulk2', value: 2 }
// ]
// select [ { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 } ]
// select by $and, $gt, $lt [ { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 } ]
// select by $or, $gte, $lte [ { id: '{random id}', name: 'kettle', value: 456 } ]
// selectNocase [ { id: 'id-peter', name: 'peter(modify)', value: 123 } ]
// error del invalid data[2].id
// change del
// del then [
//   { n: 1, nDeleted: 1, ok: 1 },        //主鍵命中並刪除
//   { n: 0, nDeleted: 0, ok: 1 },        //主鍵未命中, 屬正常結果
//   { n: 0, nDeleted: 0, ok: 0, err: 'invalid data[2].id' } //未帶有效主鍵, 屬該筆失敗
// ]
// change delAll
// delAll by find then { n: 1, nDeleted: 1, ok: 1 }
```

#### Example for encryption by js settings 
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-orm-mdb/blob/main/g-js-encryption.mjs)]
```alias
import fs from 'fs'
import wo from 'w-orm-mdb'


let username = 'username'
let password = 'password'
let opt = {
    url: `mdb://${username}:${password}`, //加密檔之密碼組成為`${username}:${password}`
    db: 'worm',
    cl: 'users',
    fdModels: './models',
    // modelType: 'js', //default
    // pk: 'id', //default
    // autoGenPk: true, //default
    storage: './worm.mdb',
    useEncryption: true,
}

//因worm.mdb可能被修改, 先刪除再由worm_encryption_def.mdb複製一份來用
if (fs.existsSync(opt.storage)) {
    fs.unlinkSync(opt.storage)
}
fs.copyFileSync('./worm_encryption_def.mdb', opt.storage) //複製加密版, 密碼為[username:password]

let rs = [
    {
        id: 'id-peter',
        name: 'peter',
        value: 123,
    },
    {
        id: 'id-rosemary',
        name: 'rosemary',
        value: 123.456,
    },
    {
        id: '',
        name: 'kettle',
        value: 456,
    },
]

let rsm = [
    {
        id: 'id-peter',
        name: 'peter(modify)'
    },
    {
        id: 'id-rosemary',
        name: 'rosemary(modify)'
    },
]

async function test() {
    //測試加密mdb


    //w
    let w = wo(opt)


    //on
    w.on('change', function(mode, data, res) {
        console.log('change', mode)
    })
    w.on('error', function(mode, data, err) {
        console.log('error', mode, err)
    })


    //delAll
    await w.delAll()
        .then(function(msg) {
            console.log('delAll then', msg)
        })
        .catch(function(msg) {
            console.log('delAll catch', msg)
        })


    //insert
    await w.insert(rs)
        .then(function(msg) {
            console.log('insert then', msg)
        })
        .catch(function(msg) {
            console.log('insert catch', msg)
        })


    //insertBulk
    await w.insertBulk([{ id: 'id-bulk-1', name: 'bulk1', value: 1 }])
        .then(function(msg) {
            console.log('insertBulk then', msg)
        })
        .catch(function(msg) {
            console.log('insertBulk catch', msg)
        })


    //save
    await w.save(rsm, { autoInsert: false })
        .then(function(msg) {
            console.log('save then', msg)
        })
        .catch(function(msg) {
            console.log('save catch', msg)
        })


    //selectByPk
    console.log('selectByPk', await w.selectByPk('id-rosemary'))


    //select all
    let ss = await w.select()
    console.log('select all', ss)


    //select by name, Jet之字串比對不分大小寫(條件僅支援系列白名單, 不支援$regex)
    let sr = await w.select({ name: 'PETER(MODIFY)' })
    console.log('selectNocase', sr)


    //del
    await w.del([{ id: 'id-peter' }])
        .then(function(msg) {
            console.log('del then', msg)
        })
        .catch(function(msg) {
            console.log('del catch', msg)
        })


    //delAll
    await w.delAll()
        .then(function(msg) {
            console.log('delAll all then', msg)
        })
        .catch(function(msg) {
            console.log('delAll all catch', msg)
        })


}
test().catch((err) => console.log('err:', err))
// change delAll
// delAll then { n: 0, nDeleted: 0, ok: 1 }
// change insert
// insert then { n: 3, nInserted: 3, ok: 1 }
// change insertBulk
// insertBulk then { n: 1, nInserted: 1, ok: 1 }
// change save
// save then [
//   { n: 1, nInserted: 0, nModified: 1, ok: 1 },
//   { n: 1, nInserted: 0, nModified: 1, ok: 1 }
// ]
// selectByPk { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 }
// select all [
//   { id: 'id-peter', name: 'peter(modify)', value: 123 },
//   { id: 'id-rosemary', name: 'rosemary(modify)', value: 123.456 },
//   { id: '{random id}', name: 'kettle', value: 456 },
//   { id: 'id-bulk-1', name: 'bulk1', value: 1 }
// ]
// selectNocase [ { id: 'id-peter', name: 'peter(modify)', value: 123 } ]
// change del
// del then [ { n: 1, nDeleted: 1, ok: 1 } ]
// change delAll
// delAll all then { n: 3, nDeleted: 3, ok: 1 }
```

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-orm-mdb/WOrm.html).
