# 規則帳本:二進位欄與位元組值

## R-BYTES 二進位欄存取位元組值,存錯欄位者明確失敗(2026-12-27 立;第 1673 項)

### R-BYTES-00 單一擁有者與站點全集

- `isBytes`(位元組值)、`isBinCol`(model 宣告為二進位)取自 w-orm-reladb 之 `src/cvBytes.mjs`(其 R39;依賴下限 1.1.107 已匯出),本套件不另備。
- 檢核與換算只在 `src/bytes.mjs`(複製在 `src/copyBytes.mjs`,w-orm 系列共用,規則見統一規格 T15.3):`getDeclBins`(宣告為二進位之欄,主鍵欄除外)、`toBinary`(存入值換為 `Buffer`)、`cvRowBytes`(一列之檢核與換算)、`cvReadBins`(讀回之 base64 換為 `Buffer`)。
- 是否於 Jet 為二進位之判定只在 `src/getCmd.mjs` 之 `getIsBin`(語句)與 `isBinRow`(判讀);位元組之 SQL 常值只由 `escVal` 產生。
- `toBinary` 不改用該檔之 `toBuffer`:有效之值(位元組值、字串、有限數字之陣列)兩者結果相同,無效者不同——`toBinary` 回 `null` 而由 `cvRowBytes` 拒絕,`toBuffer` 不檢核所給之值,陣列之洞、`NaN`、`Infinity` 與非數字元素存成 0 或轉為數字,類陣列物件、`Date` 存成錯值,其餘拋 `TypeError`(65 種值比對,29 種相同、36 種不同)。w-orm-reladb 由 sequelize 與資料庫拒絕這些值,本套件自行產生 SQL,沒有該道檢核。
- 寫入站點 3、讀取站點 3:

| 入口 | 函數 | 處置 |
|---|---|---|
| `insert`、`insertBulk`、`save` | `chkBytes` | 檢核全部筆,寫入用其 `toRows()` 所回傳之列 |
| `select` 與 `delAll`(經 `findAll`)、`selectByPk` | `queryRows` | 二進位欄之值換為 `Buffer` |
| `save` 之預讀 | `cvReadBins` | 與待寫入之 `Buffer` 比對 |

- 不適用:`del` 只讀主鍵;`insert` 撞鍵核對與 `getSamePks` 只取主鍵;條件值之位元組值由白名單(R-WL)拒收。
- 盤點(於套件根執行):
  - `rg -n "chkBytes\(" src/WOrmMdb.mjs` → 4 處 = 定義 1 + 站點 3。
  - `rg -n "queryRows\(" src/WOrmMdb.mjs` → 3 處 = 定義 1 + 站點 2。
  - `rg -n "cvReadBins\(" src/WOrmMdb.mjs` → 2 處 = `queryRows` 1 + `save` 之預讀 1。
  - `rg -n "jet\.query\(" src/WOrmMdb.mjs` → 1 處 = `queryRows` 內 model 沒有二進位欄者。新增之讀取路徑須經 `queryRows`。
  - `rg -n "getInsert\(|getUpdate\(" src/WOrmMdb.mjs` → 各處之列引數皆取自 `toRows()`。

### R-BYTES-01 二進位欄

二進位欄須同時符合:①model 宣告為二進位(`BLOB`、`STRING` 與 `CHAR` 之 `BINARY`、以字串所寫而名稱含 `blob`、`binary`、`image`,引號內之文字不計,`ENUM('image')` 為文字欄);②Jet 之欄型為二進位(`LONGBINARY`、`IMAGE`、`OLEOBJECT`、`VARBINARY`、`BINARY`)。只符合①者(如宣告 `BLOB` 而實為 `MEMO`)依一般欄位處置:字串存為文字,位元組值拒絕。

- 為何要查②:`0x…` 寫入 `TEXT`、`MEMO` 欄時 Jet 不報錯,而把位元組當成 UTF-16 文字存入;執行檔又以 base64 字串輸出二進位欄,與文字欄分不出。
- 判定方法:`SELECT [欄] AS [v] FROM [表] WHERE 1 = 0 UNION ALL SELECT 'a' AS [v] FROM (…)`。二進位欄之 `a` 成為位元組 `61 00`(輸出 `YQA=`),其他欄型仍為 `a`;空表、加密檔皆同(已實測 14 種欄型)。以 `0x6100` 為常值者全部欄型皆成為二進位,分不出;`VarType`、`TypeName` 對二進位與文字皆回 `String`,亦不可用。
- 查詢失敗(該欄不存在)者依宣告視為二進位,由其後之語句回報原因。讀取不受他方鎖定影響(R-LOCK),不會因鎖定而誤判。

### R-BYTES-02 存入

| 值 | 二進位欄 | 其他欄 |
|---|---|---|
| `Buffer`、型別陣列、`DataView`、`ArrayBuffer`、`SharedArrayBuffer` | 所指範圍之位元組(含 `byteOffset` 不為 0、長度 0) | `bytes can not be stored` |
| 字串(含 `String` 包裝物件) | UTF-8 | 不變 |
| 有限數字之陣列 | 各元素之低 8 位元 | `an array can not be stored`(R-VALFORM-01) |
| `null`、`undefined` | `NULL`、視為未給 | 不變 |
| `Blob`、`File` | `a Blob can not be stored` | 同左 |
| 其他(物件、數值、布林、`Date`、`BigInt`、含他種元素或洞之陣列) | `only bytes, a string or an array of numbers can be stored` | 物件與陣列依 R-VALFORM-01,其餘不變 |

- 訊息:`invalid data: <上表之句> at [data[<k>].<欄>]`,固定詞彙,不回顯值。同批多筆不合者取索引最小者,一列內依 model 宣告之欄位順序(同 R-DATE-03)。
- `insert`、`insertBulk`:整批 reject,不寫入任何一筆,`error` 事件一次。`save`:該筆 `{ n: 1, nInserted: 0, nModified: 0, ok: 0, err }`,同批其餘筆照常;`autoInsert: false` 且不存在者亦同。
- 次序:`chkWf` → `procPk` → `chkBytes`(含 R-VALFORM)→ `chkDates` → 寫入。宣告不為二進位之各欄先檢核,其後才查宣告為二進位之欄之欄型(R-VALFORM-02)。先於 `chkDates`,令日期欄之位元組值於 `save` 為該筆失敗而非整批 reject;已定為 `ok: 0` 之列不再檢查日期(R-DATE-02)。
- **本套件不執行 model 之 setter 與 hook,亦不採用其預設值**:所給之值即存入之值,故以所給之值判定;未給之欄不寫入,於資料庫為空值。依據:model 只供取欄位定義(`rawAttributes` 之 `type`、`primaryKey`、`field`),寫入語句由 `src/getCmd.mjs` 依所給之列產生,不建立 sequelize 之資料實例。因此 w-orm-reladb 對三者所設之 `Blob` 與位元組值之處置(其 R39)於本套件無對應之路徑。以真 Jet 驗(2027-01-01):來源〔所給、setter、hook、預設值〕× 值〔`Blob`、`Uint8Array`、`ArrayBuffer`、`Buffer`〕× 欄型〔二進位、文字、數值〕× 四條寫入路徑,192 格。
- 非資料表欄位之鍵不寫入,其值不檢核。
- 事件所帶之 `data` 為呼叫端所給之值,不是換算後之 `Buffer`。
- 只在宣告為二進位之欄有給值時,多啟動一次執行檔查欄型;其他寫入之往返次數不變。

### R-BYTES-03 讀回與比對

- `select`、`selectByPk` 之二進位欄為 `Buffer`,長度 0 者為長度 0 之 `Buffer`,`NULL` 為 `null`。欄型查詢與原查詢於同一次啟動送出;model 沒有宣告二進位欄者只送原查詢。
- `save` 以位元組比較,相同者 `nModified: 0`。

### R-BYTES-04 上限

- 一列內各二進位欄合計至多 `LEN_BYTES_MAX`(1,500,000)位元組,逾者於寫入前拒絕:`invalid data: bytes are too long at [data[<k>].<欄>], at most 1500000 bytes in one row`,`<欄>` 為其中最長者。
- 依據:Jet 對單一語句之長度有限制,單欄 `INSERT` 1,556,444 位元組可、1,556,445 報 3360(`Query is too complex`),兩欄合計亦同;取 1,500,000 留餘裕給同列之其他欄位。
- 逾欄寬(`VARBINARY(20)` 之 21 位元組)由 Jet 以 3163 拒絕,不截斷。
- 不採分段附加(`SET [欄] = [欄] & 0x…`):前段為奇數長度者結果錯誤,且多句寫入中途失敗會留下半筆。

### R-BYTES-05 以呼叫當下之位元組存入

- 各列之位元組值由 `copyRows` 以 `src/copyBytes.mjs`(內部用 wsemi `cloneData`)複製,含 `SharedArrayBuffer`、`BigInt64Array`、`BigUint64Array`、`Float16Array`,複本不與呼叫端共用記憶體;經打包之 `dist` 亦同(測試於子行程造出相同條件,`unit-bytes`〈B15 打包後之dist之條件下 …〉)。
- 不能讀取者(緩衝區已分離,或已縮小至容不下所指範圍;T15.3 第 2 項)不論位於何種欄位、是否在巢狀值內,於複製時即整批拒絕 `invalid data: must be a readable value`:`error` 事件恰一次,不載入 model,不啟動執行檔。
- 來自他領域(vm、jest)之 `ArrayBuffer`、`SharedArrayBuffer`、型別陣列同本領域之值。

### R-BYTES-06 條件

二進位欄不可作為 `select`、`delAll` 之條件:宣告為 `BLOB` 者,與以文字宣告而名稱含 `blob`、`binary`、`image` 者,由 R-FLOAT-07 於讀取前拒收;宣告為 `STRING.BINARY`、`CHAR.BINARY` 而於 Jet 為二進位者,於讀取後、過濾與刪除前以同一訊息(`column type BLOB is not supported`)拒收。二進位欄不放入記憶體過濾表。

### 破壞性變更

相對 1.0.125 之各項與舊資料之還原作法見 README〈Breaking changes: bytes in binary columns〉。舊資料(以 UTF-16LE 存成之文字)不自動轉換:檔案內沒有可分辨之標記。

### 已知限制(LB)

| 編號 | 內容 |
|---|---|
| LB1 | `BINARY(n)` 為固定長度,較短之值由 Jet 補 `00`,讀回者不同;再存同值時 `nModified` 為 1 |
| LB2 | 逾欄寬,或同列之長文字使語句過長者,由 Jet 以其訊息拒絕(3163、3360),訊息不含欄位位置 |
| LB3 | 於 Jet 為二進位而 model 宣告為他型者不處置:字串仍以 UTF-16 存入,讀回為 base64 字串;須改宣告為 `BLOB` |
| LB4 | 他 realm 之 `Blob` 不認得;`ArrayBuffer`、`SharedArrayBuffer` 自 2026-12-29 起複製後即為本領域之值(R-BYTES-05) |
| LB5 | 一批各列於送出前皆以十六進位文字存於記憶體;大型值宜分批(深層複製自 2026-12-29 起改用 wsemi `cloneData`,1 MB 約 0.5 毫秒,不再是主要成本) |
| LB6 | GUID 欄宣告為 `BLOB` 者被判為二進位,不支援;應宣告為 `UUID` 或 `STRING` |
| LB7 | Jet 為二進位而 model 未宣告為二進位者(含只在引號內出現 `image` 等字樣之文字型別,如 `TEXT DEFAULT 'image'`):位元組值拒絕,文字照存而讀回為 base64 文字(實測)。應宣告為 `BLOB`。引號內之字樣於 1.0.127 以前計入判定,此類宣告原可存讀位元組值(主控 2026-12-27 裁定接受,README〈Breaking changes〉已列) |

### 測試

| 條目 | 測試檔 |
|---|---|
| 換算、分類(含引號內之文字)、上限之純函數;R-BYTES-01 查詢之時機與失敗;R-BYTES-05(替身實例) | `test/unit-bytes.test.mjs` |
| R-BYTES-02、03、04、06(真 Jet;四條寫入路徑,加密檔與未加密檔) | `test/unit-bytes-store.test.mjs` |
| R-BYTES-02 之拒絕、宣告不符、欄名恰為 `v`(判定欄型之語句以之為別名)、setter 與 hook 不執行(真 Jet) | `test/unit-bytes-reject.test.mjs` |
| R-BYTES-02 之來源(所給、setter、hook、預設值)192 格(真 Jet) | `test/unit-bytes-source.test.mjs` |
| R-BYTES-05 之緩衝區已分離、已縮小,不啟動執行檔(替身實例) | `test/unit-callsnap.test.mjs`;複製本身 `test/unit-copybytes.test.mjs`(共用) |

共用層 `test/unit-bytes-setup.mjs` 不含案例;應存之位元組由其逐案明列,存入內容以 Jet 直接取回核對。
