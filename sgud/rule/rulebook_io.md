# 規則帳本 — 執行檔往返、多筆寫入與對外結果類

本檔為規則帳本 `rulebook.md` 之分檔。範圍:與 `connMDB.exe` 往返之讀取、時限與中介檔,寫入遇他方鎖定之等候,多筆 `insert`,以及交給呼叫端之結果與訊息。連線開啟之重試見 `rulebook_open.md`,執行檔之取得見 `rulebook_bin.md`。

同一情境之行為與訊息以 w-orm-reladb 為準;不同者於該條寫明 Jet 之理由。

## R-ROWS 執行檔之結果

### R-ROWS-01 查詢之輸出檔讀不完整即整次拒絕

- 執行檔回報成功之查詢,其輸出檔不存在、讀不到、任一行不是合法 UTF-8 或不是 JSON 物件、或讀得之列數與回報之 `count` 不同者,整次以固定詞彙 `can not read query results of connMDB.exe` 拒絕,不回部分列、不回空陣列。
- 以查詢結果作判斷之函數皆因此拒絕,不當成查無:`select`、`selectByPk`、`delAll`、`save` 之預讀、`insert` 之主鍵核對。
- 讀取由 `src/readRows.mjs` 單一擁有:逐塊讀取,以位元組 0x0A 分行(JSON 字串內可有未跳脫之 U+2028、U+2029 與 `\r`,故不用 `readline`),整行湊齊才解碼(多位元組字元跨塊不毀損),輸出總量不受單一字串長度上限之限制。
- 解碼與解析由同檔之 `parseObj` 為之(嚴格 UTF-8、須為物件),結果檔亦用之:寬鬆解碼會把毀損之位元組換成 U+FFFD,主鍵因此變成另一個值而不報錯。

### R-ROWS-02 結果檔分三種

| 情形 | 對外 | 寫入類之結果 |
|---|---|---|
| 沒有產出結果檔 | 執行檔之失敗文字;無文字者為 `connMDB.exe did not produce result file` | 執行檔已啟動者不明 |
| 有結果檔而讀不到,或內容不合下述形狀 | `can not read result file of connMDB.exe` | 不明 |
| 逾時(R-TIMEOUT-01) | `query timeout`,`code` 為 `TIMEOUT` | 不明 |

- 形狀之判定集中於 `src/jet.mjs` 之 `isRes`(由 `readRes` 呼叫),各函數不另作防禦。合格者:
  1. 合法 UTF-8 之 JSON 物件,`ok` 為布林,`results` 為陣列且各項為物件、`ok` 為布林;
  2. `ok` 為真:各項皆 `ok` 為真,且項數等於送出之指令數;
  3. `ok` 為假:項數不多於指令數,`error` 為字串,且至少有一項失敗或 `error` 不是空字串(提交失敗、請求檔讀不到、指令缺欄位者無失敗之項)。
- 上列條件以真執行檔產出之各種結果訂定(成功、逐筆失敗、首錯即停、交易回滾、開檔失敗、請求檔讀不到、指令缺欄位、空指令),一種都不誤拒;`stopped`、`rolledBack`、`openFailed` 不檢核。執行檔改版而改變結果之形狀者,須同時改本條與 `isRes`。
- 讀不到(系統錯誤,如被占用)者重讀至多 3 次,只重讀檔案,不重新啟動執行檔;內容不合法與檔案不存在者不重讀。
- 結果不明者不自動重做;README 載明須先查詢再決定是否重做。

### R-BATCH-01 沒有任何逐筆結果之失敗即整批拒絕

- 執行檔整批失敗(`ok` 不為真且 `results` 為空,如讀不到輸入檔)與連線開啟失敗(`openFailed`)不屬於任何一筆:全部函數,含 `save`(預讀與寫入)、`del`,一律以執行檔所給之原因(遮罩後)拒絕,`error` 事件一次,不發 `change`,不以 `can not read data`、`can not delete data` 逐筆回報。
- 判定只在 `src/runLocked.mjs` 之 `isBatchFailed`。盤點:`rg -n "isBatchFailed\(" src/` → 5(定義 1、`runLocked` 內 1、`save` 2、`del` 1)。

## R-TIMEOUT 執行時限

### R-TIMEOUT-01 每次啟動執行檔皆有時限

- `opt.queryTimeoutMs`,預設 300000(名稱、預設與無效值之處置同 w-orm-postgresql);有效值為 1 至 2147483647 之整數,可為數字字串,其餘用預設;讀取即拋錯者依 `R-READABLE`。
- 時限以每次啟動計,一個操作可啟動多次;`R-OPEN` 之重試各次分別計時。同一值兼作遇他方鎖定時之累計等候上限(R-LOCK-01),不另設選項。
- 逾時由 wsemi `execProcess` 結束執行檔及其子行程;是否逾時以 `onTrace` 之 `settle` 原因判定,不比對訊息文字。
- 逾時不重試;同一實例之佇列照常處理下一個操作。
- 全部啟動執行檔之處皆由 `WOrmMdb.mjs` 之 `createJet` 取得介面,時限因此一致。盤點:`rg -n "jetOpen\(" src/WOrmMdb.mjs` → 1。

## R-TEMPFILE 中介檔

### R-TEMPFILE-01 每次執行後皆刪除

- 輸入檔(含連線設定,加密檔者含資料庫密碼)、結果檔與查詢輸出檔寫在作業系統之暫存資料夾;正常、失敗、逾時三種路徑皆於 `finally` 刪除。
- 刪不掉者(執行檔剛被結束而尚未釋放、被占用)重試至多 8 次;仍刪不掉者輸出一行診斷 `delete temporary files failed`,不含路徑與內容,不改變該次結果。
- 行程被強制結束時可能留下;不自動清掃他次留下之檔。README 載明。

## R-LOCK 寫入遇他方鎖定

### R-LOCK-01 等候後只重做未生效者,至上限為止

- 他方以交易寫入期間,本方之寫入語句由引擎自行等待數秒後以 3218 回報;該語句確未生效(刪除全表者亦為整句未生效),於交易內者整批已回滾,故重做不會重複寫入。讀取不受影響。
- 全部寫入路徑同一處置:單筆與多筆 `insert`、`insertBulk`、`save`、`del`、`delAll`(有條件與無條件)。實作由 `src/runLocked.mjs` 單一擁有,`WOrmMdb.mjs` 之寫入語句不得直接經 `jet.run` 送出。盤點:`rg -n "runLocked\(si\.jet\.run" src/WOrmMdb.mjs` → 7;`rg -n "si\.jet\.run\(" src/WOrmMdb.mjs` → 5,皆為查詢。
- 只重做確知未生效者:逐筆獨立者(`save`、`del`)只重送回報 3218 之各筆,其餘各筆之結果與位置不變;交易者以 `rolledBack` 為真且末筆結果為 3218 為前提整批重送。
- 同批內主鍵相同者(以 `kLoose` 認定,含大小寫、尾端空白、全半形等變體)依輸入順序生效:較前者遇鎖定時,其後之同鍵者隨之等候,不先於其重做而生效,故 `save`、`del` 之最終內容與各筆結果同未遇鎖定時。作法為其後尚有同鍵者之指令以 `stopOnError` 送出,失敗即停,停止時尚未執行者隨後接續;`save` 之較前者須重新預讀者(更新未命中、插入撞鍵),其後之同鍵者留待同一回合一併重新預讀。同批無同鍵者,送出之指令與啟動次數不變。
- 上限以累計時間計而不設次數:自該次操作第一次遇 3218 起累計至 `opt.queryTimeoutMs`,間隔由 100 毫秒逐次加倍至 3 秒。上限所限者為等候時間:最後一次嘗試於上限到時開始;系統忙碌時可能略晚。同一操作之各回合與再試共用同一累計。用盡後以最後一次之 Jet 訊息結束:`insert`、`insertBulk`、`delAll` 拒絕,`save`、`del` 為該筆 `ok` 為 0 並附 `err`。
- 逾時、結果檔讀不到、執行檔中途結束者結果不明,不重做(R-ROWS-02)。重做期間執行檔整批失敗者依 R-BATCH-01 拒絕。
- 等候期間佇列中之其他操作依序等待:`opt.useStable` 為 true 時同一行程內各實例共用同一佇列。README 載明。

## R-INS 多筆 insert

### R-INS-01 全有全無,只略過主鍵已存在者

執行檔於交易模式下首錯即停並回滾,故作法為:

1. 查出已存在之主鍵並排除;同批重複者只留第一筆。
2. 其餘於一個交易內寫入。
3. 撞重複鍵(3022)而回滾者,自該筆起以 `=` 語句查詢並排除後再試;庫內查無者,於下一次交易內在該筆之前先查詢(交易內看得到同批先插入之列),仍查無即為撞及其他唯一索引,整批拒絕。
4. 於交易內查得同一主鍵者,即確認同批內有變體:以寬鬆鍵(`src/pk.mjs` 之 `kLoose`,涵蓋範圍見 R-PKLOOSE-01)分組,於一次啟動內由 Jet 逐對判定是否相等,一次排除全部確認相等者,先出現者保留。每次操作至多做一次;漏網者(寬鬆鍵不同而 Jet 視為相等,或同組超過 40 個)仍依第 3 點逐筆排除。主鍵為數字者以其文字分組,不同之數字不詢問。
5. 遇他方鎖定(3218)而回滾者依 R-LOCK-01 等候後重做,與撞鍵之次數分開計。
6. 撞鍵而連續 5 次未能排除任何一筆,以 Jet 之錯誤拒絕。
7. 其他錯誤、開啟失敗、未確知已回滾者,不再試,整批拒絕。

- 主鍵是否相等以 Jet 為準:快速鍵相同者必為同一主鍵,其餘以 `=` 語句判定(R-PK-01);寬鬆鍵只縮小比較範圍,不作為相等之依據。
- 任何拒絕皆不留下部分寫入。主鍵已存在而略過之筆不送 Jet,其他欄位之型別不由 Jet 檢查。
- 交易內之查詢只於失敗時讀取其輸出檔,且只讀失敗指令前一筆(`jet.run` 之 `rowsOnError`);交易成功後不再讀取任何檔案,不會於已寫入後拒絕。
- 啟動執行檔之次數:多筆無衝突 2 次,全數已存在 1 次;單筆而主鍵不存在者 1 次(單一語句),已存在者 2 次(撞鍵後查詢確認);已存在而快速鍵辨識不出之變體很多時,核對之筆數倍增,次數不隨筆數成長;同批內有此類變體而寬鬆鍵相同者,1 筆為 7 次,2 筆以上皆為 8 次。
- 第 1 點以主鍵值查詢,故 model 之主鍵型別須與資料表之欄型一致;不一致者由 Jet 以型別不符拒絕。
- `n`、`nInserted`、`returnList` 與事件次數之約定不變。

## R-LIFE-05 結果定案後之關閉失敗

(R-LIFE 之其餘各條見 `rulebook_data.md`)

- 各函數於 `finally` 關閉自建實例;關閉失敗不改變結果:成功者照樣 resolve,失敗者照樣以原錯誤拒絕,輸出一行診斷 `sequelize close failed`(`mode`、`errType`、`errCode`)。適用 `select`、`selectByPk`、`insert`、`insertBulk`、`save`、`del`、`delAll`,以及匯入 model 失敗後之關閉(`mode` 為 `init`)與條件過濾表之關閉。
- 呼叫端直接呼叫 `init()` 所回傳之 `close` 者照舊拒絕。
- 與 w-orm-reladb 之差異:該套件之 `select`、`selectByPk` 於關閉失敗時仍拒絕;本套件之 sequelize 只在記憶體內,數據皆由執行檔讀得且連線已關閉,關閉失敗不影響所得之列。

## R-LIFE-06 重複呼叫 `close` 皆得實際之結果

- `init()` 所回傳之 `close` 只關閉一次:記下首次呼叫之 Promise,其後每次皆回傳同一個.關閉進行中再呼叫者等到關閉完成才 resolve,關閉失敗者每次皆以同一錯誤拒絕.
- 不得以旗標略過其後之呼叫:旗標於關閉完成之前即設定,再呼叫者會在關閉尚未完成,或已失敗時得到成功.
- 關閉之動作於 Promise 建立之後才執行,故關閉途中(如 sequelize 之 hook)再呼叫者亦得同一個 Promise.
- 沒有 sequelize 可關閉者(匯入 model 失敗)照樣 resolve.

## R-PATH-01 欄名不作為路徑字串解析

- 以欄名、`opt.pk` 或 model 名稱取值者一律用陣列路徑(`get(v, [opt.pk])`)或自有屬性,不用樣板字串,令名稱含 `.` 者不被拆成巢狀路徑。
- 盤點:`rg -n "get\([^,]+, (\`|opt\.pk)" src/` → 0。此掃描(與測試之 K2 案)逐行比對,`get` 之引數跨行書寫者掃不到(LIO6)。
- Jet 之欄名不得含 `.`,故以純函數與替身實例驗證。

## R-STORAGE-01 createStorage 之種類判定

- 以 wsemi `fsGetEntryKind` 判定 `opt.storage` 目前之種類:檔案回 `existed`;不存在者建立;資料夾與其他種類者以 `invalid opt.storage: must be a file or not exist` 拒絕;無從得知狀態者以 `can not get state of opt.storage` 拒絕並附系統錯誤碼 `code`。
- 連結者以其所指之種類為準,依上述各自處置(`fsGetEntryKind` 不跟進連結,故另以 `fs.statSync` 取之):其他函數本即經連結讀寫該檔。
- 兩種拒絕皆發出一次 `error` 事件,不回顯路徑,不啟動執行檔。
- 建檔失敗者只得系統之一般性訊息,不附原因(執行檔所給者即為 .NET 之一般性訊息)。README 列出常見原因:上層資料夾不存在、檔名不合法或過長、資料庫密碼超過 20 字元。

## R-STOREOPT-01 決定儲存位置之設定給了而無效者拒絕,不改用預設

2026-12-27 立(第 1681 項;w-orm 系列統一規格 T14;同 w-orm-reladb 之 R40)。成因:`opt.url`、`opt.db`、`opt.cl`、`opt.storage`、`opt.fdModels` 給了而不是有內容之字串(設成空字串之環境變數、數值、`URL` 物件)時,原忽略而用預設,資料寫進預設之 `./worm.mdb` 而沒有任何提示。

1. **未給**:`opt` 與五鍵為 `undefined`、`null` 者取預設。
2. **五鍵無效**:給了而不是有內容之字串者拋 `invalid opt.<鍵>: must be a non-empty string`。只有空白之字串為有內容。
3. **`opt` 無效**:給了而不是物件者拋 `invalid opt: must be an object`。類別實例、無原型物件、模組命名空間、自訂標籤之物件與 `Proxy` 照收,繼承之鍵照讀;陣列、函數與內建型別(`Map`、`Date`、包裝物件、`Blob`、`File`、`DOMException` 等)不收,不看其標籤(統一規格 T15.5)。
4. **時機與訊息**:建構時同步拋 `Error`,先於任何檔案、資料夾與執行檔之動作;固定詞彙,不回顯輸入值;不改寫呼叫端之 `opt`。不可讀者(R-READABLE)、孤立代理(R-WF)、`opt.url` 解析失敗(R-DIAG-06、R-URLCRED-01)之訊息不變。
5. **次序**:不可讀者先報;其後依 db、cl、url、storage、fdModels 之序檢核本規則與孤立代理,再後為 `pk` 之孤立代理、`useEncryption` 不可讀、`opt.url` 之解析。每鍵只讀一次,檢核之值即使用之值。
6. **以點結尾**:`opt.storage`、`opt.fdModels` 之任一段(以 `/` 與 `\` 分段)以點結尾者拋 `must not end with a dot`;段落為 `.`、`..` 者照收。Windows 開檔時去除該點,`k.` 與 `k` 為同一檔(實測)。`opt.url`、`opt.db`、`opt.cl` 不套:前二者不組成路徑,`opt.cl` 之後另接副檔名,可否作檔名由 R-MODELNAME 檢核。
7. **檔名以空白結尾**:`opt.storage` 之最末段以半形空白結尾者拋 `must not end with a space`(`k ` 與 `k` 為同一檔,實測)。最末段依 `path.win32.resolve` 取,`k /`、`k /.` 亦屬之。資料夾之名稱以空白結尾者為另一處(實測),照收;`opt.fdModels` 只為資料夾,不套。與 6 皆不合者報 6。
8. **與 w-orm-reladb 之差異**:該套件之 `file:` 開頭者交 sqlite 處置而不套 6、7;本套件一律為檔案路徑,照套。
9. **`genModelsByTabs(fd, …)` 之 `fd`**:同 `opt.fdModels` 之 1、2、4、6 與孤立代理,訊息以 `invalid fd: ` 開頭,同步拋出,先於建立資料夾與寫檔;未給者為 `./models`(不取 `opt.fdModels`,維持原行為)。檢核由 w-orm-reladb(1.1.109 起)之 `genModelsByTabs` 為之,本套件不重複檢核。
10. **不適用**:`modelType`、`pk`、`autoGenPk`、`useStable`、`useEncryption`、`queryTimeoutMs`、`logging`、`logDetail`、`funLog`,可讀而型別不符者仍忽略並用預設。
11. **於建構時解析為絕對路徑**(2026-12-29):`opt.storage`、`opt.fdModels` 檢核後以 `path.resolve` 解析,其後改變工作目錄不影響;`genModelsByTabs` 之 `fd` 於呼叫當下解析。
12. **`opt.storage` 不得含分號**(2026-12-29):解析成絕對路徑後含 `;` 者拋 `invalid opt.storage: must not contain a semicolon`,工作目錄之路徑含分號而 `opt.storage` 為相對路徑者亦同;`opt.fdModels` 不套。成因:連線字串以分號分隔各項而無從跳脫,不改執行檔。其他字元以真 Jet 量測(系統字碼頁 950):單引號、`=`、`{}`、`#`、`!`、`[]`、`%`、`&`、`+`、`~`、`,`、`^`、反引號、非首尾之空白、中文皆可建檔、重新開啟並讀寫。
13. **不檢**:只有大小寫不同之名稱於 Windows 為同一檔,README 載明。
14. **儲存路徑須為本機系統字碼頁可表示之字元**(2026-12-29 裁定:現階段只以文件載明,不檢;於建構時或於執行檔內拒絕另立項):`opt.storage` 解析成之絕對路徑(含相對路徑所依之工作目錄)皆適用。其他字元(如字碼頁 950 之 `é`)建檔失敗,或檔案建於以近似字代替之名稱(實測),為執行檔所用之連線元件之限制。README 載明。

公開入口之核對(單次呼叫可否覆寫上列各鍵):

| 入口 | 可覆寫者 | 處置 |
|---|---|---|
| `WOrmMdb(opt)` | 五鍵 | 1～8 |
| `genModelsByTabs(fd, tabs, opt)` | `fd`(即寫出 model 檔之資料夾) | 9 |
| `createStorage()`、`init()` | 無引數 | 不適用 |
| `select`、`selectByPk`、`insert`、`insertBulk`、`save`、`del`、`delAll` 之 `option` | 只有 `instance`(`init()` 所得之實例,其位置於建構時已定)與 `returnList`、`autoInsert` | 不適用 |
| `WOrmMdb.ensureBins(opt)` | 執行檔之快取位置,非資料之位置 | 不適用,由 wsemi `fsEnsureBins` 檢核 |

路徑於呼叫當時定案之站點全集(11;2027-01-01 核對):

| 收路徑或組路徑之處 | 何時成為絕對路徑 |
|---|---|
| `opt.storage`(`src/WOrmMdb.mjs`) | 建構時,檢核後以 `path.resolve` 轉;其後 `createStorage`、`init`、七個函數與交給執行檔者只用該值 |
| `opt.fdModels`(`src/WOrmMdb.mjs`) | 同上;`src/queryMemory.mjs` 找 model 檔時所用者已是絕對路徑 |
| `genModelsByTabs` 之 `fd` | 不轉:w-orm-reladb 之該函數為同步函數,返回前已寫完各檔 |
| `WOrmMdb.ensureBins` 之快取位置 | 由 wsemi `fsEnsureBins` 處置 |
| 中介檔之資料夾(`src/jet.mjs`、`src/readRows.mjs`) | 非使用端所給之引數,取自作業系統之暫存資料夾 |

- **單一擁有者**:`w-orm-reladb/src/chkStoreOpt.mjs` 之 `chkOpt`、`getLoc` 與 `w-orm-reladb/src/chkFileName.mjs`(7),本套件直接匯入而不另備;不套 6 者由呼叫端以 `getLoc` 之第 4 引數(`noPath`)指定。`opt` 是否為物件(3)依統一規格 T15.5。
- **測試案例表**:`test/tools/storeOptCases.mjs` 為系列共用檔(統一規格 T15.1;不隨 npm 包發布),改動時須各套件同步。
- **盤點**:`rg -n "chkOpt\(|getLoc\(" src/WOrmMdb.mjs` → `chkOpt(` 1 處(先於各鍵之讀取)、`getLoc(` 6 處(`storage` 2、其餘四鍵各 1)。

## R-URLCRED-01 網址內之帳號與密碼

- `opt.useEncryption` 為 true 時,帳號與密碼各自以百分比解碼後使用。下列各項於建構時拋 `invalid username or password in opt.url`:
  1. `mdb://` 之後有未編碼之 `@` 或 `://`:既有解析方式會把其後之文字略去,帳密因此被截短(同 w-orm-reladb);
  2. 無法解碼,或解碼後含 NUL 或孤立代理;
  3. 解碼後之資料庫密碼(`帳號:密碼`)含 `;`、首尾為空白(含全形空白等,以 `trim` 判定)或以引號(`"`、`'`)起首,不論是否編碼。Jet 之連線字串會於 `;` 截斷、去除首尾空白、把起首之引號視為引號,檔案實際之密碼因此與所給者不同,另一組帳密可開啟同一檔(實測);不以引號包住密碼繞過。
  4. 解碼後之資料庫密碼以引號結尾,或含空白類(U+0009～U+000D、U+0085)以外之控制字元。檔案建得出,而開啟時連線字串不合規格,以同一帳密亦開不了(實測)。
- 為 false 時不使用帳密,不解析帳密段、不解碼亦不作上列檢核(U5):`mdb://`、`mdb://:`、`mdb://a:b` 皆可(2026-12-29,1.0.129 以前 `mdb://` 被拒)。只有方言名而沒有 `://` 者(`mdb`)照舊拒絕。為 true 者照舊必須有帳號與密碼。
- 網址內所寫者與解碼後者兩種形式皆登記為診斷輸出之秘密。
- 解碼後之值:`@`、`:`、`/`、`%`、`=`、非首尾之空白與引號、非 ASCII 皆可建檔並重新開啟,且不同之帳密開不了同一檔(真 Jet 測試);帳號以 `=` 起首者建檔失敗。判定「開得了」以指令執行成功為準:連線字串不合規格時 `openFailed` 為 false 而指令仍失敗。帳號、冒號與密碼合計之長度上限由 Jet 決定(20 字元可用),超過者建檔失敗,訊息見 R-STORAGE-01;本套件不另行檢核。

## R-EVCOPY-01 change 事件之結果為複本

- 訂閱函數所得之結果為深層複本,改寫後呼叫端所得之回傳值與其他事件所帶者皆不變;`save` 逐筆之 `insert` 事件亦同。
- 事件所帶之資料與結果、回傳值、呼叫端所給之資料三者互不影響,成功、逐筆失敗與整批拒絕皆然:資料為呼叫當下之複本(R-WF-04),`error` 事件只帶文字。同一次 `save`、`del` 之各事件所帶之資料列為同一份複本,較前事件之訂閱函數改寫之,較後事件看得到。
- 無訂閱者時不發出、不複製。派發之方式與各監聽函數出錯之處置見 `rulebook_evt.md` 之 R-EVSEND-01。

## R-ERRMSG-01 錯誤訊息文字

- `error` 事件之文字與逐筆結果之 `err` 皆只由 `getErrMsg` 組出:以 wsemi `getErrorMessage` 取文字,取不到者為 `unknown error`(同 w-orm-reladb);外來文字於取得後遮罩,固定詞彙不遮罩。
- 逐筆 `err` 與該筆之 `error` 事件相同。
- 整批拒絕所 reject 者為錯誤值本身(外來者經 `diag.err` 遮罩,不含憑證者為原值),不換成文字;`unknown error` 只見於 `error` 事件與逐筆 `err`。

## R-ROWFORM-01 寫入之欄位只取自有可列舉屬性

- 繼承之屬性、類別之存取器、不可列舉之屬性不寫入且不讀取;自有之存取器取其值寫入;列自帶之 `toJSON` 不呼叫。
- `insert`、`insertBulk`、`save`(更新)、`save`(插入)所存者一致,且與 w-orm-reladb 同(測試以同一輸入於兩套件對照)。
- 陣列內之物件沒有任何自有可列舉屬性者(空物件、欄位全在原型或類別存取器上、不可列舉)視為未帶主鍵之一筆,依 `autoGenPk` 補新主鍵或拒絕,`del` 者該筆 `ok` 為 0;批次只有該列時與同批多列時一致,不當成無資料。
- 無資料者:空陣列;只有一個 `null`、`undefined`、空字串、`NaN` 或空陣列之陣列;非物件;不在陣列內而沒有自有可列舉屬性之單一物件。回空結果,不發事件。批次中其他不是物件之元素見 `rulebook_evt.md` 之 R-ROWSHAPE-01。
- 每一列於呼叫當下各自複製:同一物件於批次出現多次者照常處理,不共用參照(`insert` 首筆計入、其餘視為已存在;`insertBulk` 依重複主鍵拒絕;未帶主鍵者各自補值);不寫入呼叫端之物件。
- `snapData`(`src/WOrmMdb.mjs`)一律把列陣列交給四個寫入函數,無資料者為空陣列;有無資料之判定只在該處。
- 攤平之作法見 `rulebook_data.md` 之 R-WF-04 第 2 點;主鍵欄見 `rulebook_pk.md` 之 R-PKOWN。

## R-SAVESAME-01 save 之內容比較

- 待更新之欄取自 `src/getCmd.mjs` 之 `getSets`(自有、屬 model 之欄、值不為 `undefined`、非主鍵欄),`UPDATE` 之 `SET` 用同一份;各欄皆與預讀所得之現值相同者不送 `UPDATE`,`nModified` 為 0。
- 值為 `undefined` 之欄視為未給:不寫入,亦不納入比較。`null` 為有值,清空該欄。
- 同批內較前之同鍵者將寫入時,其後者不以預讀內容判同,一律送出(`nModified` 為 1),最終內容恆以最後一筆為準(與其他 w-orm 套件一致);沒有待更新欄者仍不送。不以「較前者套用後之內容」比較:較前者可能寫入失敗。
- 比較與寫入若各取各的欄,會有[比較認定有改動,而語句未寫入該改動]之落差(曾以 `undefined` 之欄發生)。

## R-OPTVAL-01 選項之無效值視為未給

- `opt.modelType` 只收 `js`、`json`(區分大小寫),其餘用 `js`,令載入失敗之訊息指向實際尋找之檔名。
- `save` 之 `option.autoInsert` 非布林值者用預設 `true`。
- 讀取即拋錯者不適用本條,依 `R-READABLE` 拒絕。`insert`、`insertBulk`、`save`、`del` 先讀取全部選項才判定有無資料,故無資料時同樣拒絕。

## 已知限制(LIO)

| # | 內容 |
|---|---|
| LIO1 | 結果不明之寫入(R-ROWS-02)無從由本套件判定是否已生效,須由呼叫端查詢 |
| LIO2 | 多筆 `insert`、`insertBulk`、有條件之 `delAll` 於整個交易期間持有鎖定;他方持有鎖定超過 `opt.queryTimeoutMs` 者,本方之寫入仍會失敗(R-LOCK-01),須由呼叫端分批或協調 |
| LIO3 | 資料庫密碼不得含 `;`、首尾為空白或以引號起首,編碼後亦然(R-URLCRED-01);以舊版建立之此類檔案,其實際密碼為被 Jet 去除該部分後者,須改以該密碼開啟。以引號結尾或含控制字元者同樣不得使用,以舊版建立之此類檔案本套件開不了 |
| LIO4 | 帳密含 `@`、`://` 者須編碼,未編碼者於 `opt.useEncryption` 為 true 時拒絕(R-URLCRED-01);以舊版建立之此類檔案,其實際密碼為第一個 `@` 或第二個 `://` 之前者 |
| LIO5 | 建檔失敗之訊息不附原因(R-STORAGE-01);執行檔改取內層訊息時一併處理 |
| LIO6 | R-PATH-01 之原始碼掃描可被跨行寫法繞過;行為另由純函數與替身實例之案驗證 |
| LIO7 | 寬鬆鍵(`kLoose`)不同而 Jet 視為相同之主鍵(R-PKLOOSE-01 之不涵蓋者,如 `aa` 與 `aー`)同批出現且較前者遇鎖定時,`del` 及「主鍵原不存在」之 `save` 之先後不受 R-LOCK-01 之依序處置保障;主鍵原已存在之 `save` 以庫內之主鍵值比對,不受此限(2026-12-29) |

## 對應測試

| 規則 | 測試 |
|---|---|
| R-ROWS-01、02,R-TIMEOUT-01,R-TEMPFILE-01 | `test/unit-jet-io.test.mjs`(假執行檔造出各種結果與不合之形狀;七個函數逐一;另以真執行檔之各種形狀為對照)、`test/unit-readrows.test.mjs`(讀取函數;跨塊、分行字元、大輸出、非物件、非法 UTF-8) |
| R-BATCH-01 | `test/unit-jet-io.test.mjs`(各函數與 `save` 之寫入階段)、`test/unit-diaglog-wire.test.mjs`(連線開啟失敗) |
| R-LOCK-01 | `test/unit-locked.test.mjs`(替身:上限與其預設值、間隔、只重做未生效者、與撞鍵分開計、同批同鍵依序生效〔K7〕;真 Jet:他方行程以交易寫入期間各種寫入皆成功) |
| R-INS-01 | `test/unit-insert-atomic.test.mjs`(真 Jet:另有唯一索引、型別錯誤、大小寫與全半形、同批變體、多行程重疊主鍵、啟動次數)、`test/unit-jet-io.test.mjs`(交易內查詢只於失敗時讀取)、`test/unit-insert.test.mjs`、`test/unit-concurrency.test.mjs` |
| R-LIFE-05 | `test/unit-close-failed.test.mjs`(七個函數成功與失敗各一案) |
| R-LIFE-06 | `test/unit-close-failed.test.mjs`(L5:進行中與失敗後再呼叫、關閉途中再呼叫、匯入失敗者)、`test/unit-instance-lifecycle.test.mjs`(首次並行) |
| R-PATH-01 | `test/unit-path-keys.test.mjs`(純函數、替身實例、原始碼掃描) |
| R-SAVESAME-01 | `test/unit-save.test.mjs` |
| R-STORAGE-01 | `test/unit-create-storage-kind.test.mjs`、`test/unit-create-storage.test.mjs` |
| R-STOREOPT-01 | `test/unit-storeopt.test.mjs`(五鍵 × 無效值 15 種、`opt` 42 種、名稱、未給、照收之 `opt` 形式、次序、每鍵讀取次數、`genModelsByTabs` 之 `fd`、每次呼叫後立即改變工作目錄;每一拒絕案同時斷言沒有建出檔案、沒有採用任何位置;觀察工具 `test/tools/storeOptWatch.mjs`)、`test/unit-wellformed.test.mjs`、`test/unit-readable.test.mjs` |
| R-URLCRED-01 | `test/unit-urlcred.test.mjs`(真 Jet 建檔與重新開啟)、`test/unit-urlerr.test.mjs` |
| R-EVCOPY-01、R-ERRMSG-01 | `test/unit-event-copy.test.mjs`(V3 為五個寫入函數 × 成功與失敗)、`test/unit-event.test.mjs` |
| R-ROWFORM-01 | `test/unit-rowforms.test.mjs`(本套件與 w-orm-reladb 對照;F4 只有一列、F5 同一物件多次) |
| R-OPTVAL-01 | `test/unit-options.test.mjs`(O3 為無資料時);`opt.queryTimeoutMs` 見 `test/unit-jet-io.test.mjs` |

各測試檔之受測原始碼可由環境變數 `WORM_SRC_DIR` 指向他份 `src/`,供變異驗證使用。
