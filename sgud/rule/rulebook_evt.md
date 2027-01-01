# 規則帳本 — 事件之派發、呼叫當下之快照、列之形狀與複製

本檔為規則帳本 `rulebook.md` 之分檔(2026-12-29,kb1774;晚於 1.0.129)。四條與 w-orm-reladb 之 R41、R42、R44 為同一作法。

**共用檔**(2027-01-01 起;規則見 w-orm 系列統一規格 T15,本檔只記本套件之接線):

| 檔 | 相同之範圍 |
|---|---|
| `src/hasRows.mjs`、`src/copyBytes.mjs`、`src/hideAccessors.mjs`,與其測試 `test/unit-hasrows.test.mjs`、`test/unit-copybytes.test.mjs`、`test/unit-hideaccessors.test.mjs`、`test/tools/storeOptCases.mjs` | w-orm 系列各套件逐位元組相同,改其一須同一輪改完各套件;比對指令見 T15.1 |
| `src/copyRows.mjs` | 與 w-orm-reladb 逐字相同 |
| `chkOpt`、`getLoc`、`chkFileName` | 自 w-orm-reladb 匯入,不另存一份 |

## R-EVSEND-01 每個監聽函數皆被呼叫,其出錯不影響操作

- `change`、`error` 一律經 wsemi `evEmit(ee, 名稱, 引數, { funError })` 發送,不直接呼叫 `ee.emit`;出口只有 `emitChange`、`emitError`。
- 每個監聽函數依註冊順序皆被呼叫,不因前者同步拋錯而中止;引數與次數同未出錯時。
- 同步拋錯與回傳之原生 Promise 被拒絕者,各輸出一次診斷(`change handler threw`、`error handler threw`,摘要為 `mode` 與 `errType`),不成為未處理之拒絕,不另發事件,不影響操作之結果與送出之語句。
- 發送後即續行,不等待監聽函數完成;沒有監聽函數者不複製亦不輸出。
- **時機**:`change` 於操作整批成功後發出,含 0 筆異動,實際筆數看結果;整批 reject 者不發。結果為複本(R-EVCOPY-01)。
- **盤點**:`rg -n "evEmit\(ee" src/` → 2 處;`rg -n "\bee\.emit\(" src/` → 0 處。
- **測試**:`test/unit-evthandler.test.mjs`(情境於 `test/tools/evtScenario.mjs`,以子行程執行並計未處理之拒絕,須為 0)。

## R-CALLSNAP-01 引數於呼叫當下取快照

- `data`、`find`、`selectByPk` 之主鍵、`option` 於函數被呼叫之當下、進佇列之前取快照:其後呼叫端改值、刪鍵、加鍵、對 `$in` 之陣列加元素、改動 `Date`,皆不影響該次操作,不論佇列是否忙碌與 `useStable` 之值。
- `option` 只取第一層(`KS_OPT` 所列之成員),`instance` 為原參考。
- 不合法之 `find`、不可讀之 `option` 成員於快照時記下其錯誤,於原處(`takeFind`、`getOpt`)才拋出,失敗之通道、訊息與次序不變。
- `find` 之檢核與複製為同一次走訪(wsemi `cvOrmFind`),不先以通用之深層複製取複本再檢核:複製時會去除不可列舉之鍵並把存取器變為值,原應拒絕之條件因而變寬(實測:只有不可列舉之鍵者成為 `{}`,即全部資料)。
- 其他公開函數:`createStorage`、`init`、`ensureBins` 沒有引數;`genModelsByTabs` 為同步函數。
- **盤點**:`rg -n "takeFind\(" src/WOrmMdb.mjs` → 3 處 = 定義 1 + `select`、`delAll` 各 1;`rg -n "getOpt\(option, '" src/WOrmMdb.mjs` → 9 處。
- **測試**:`test/unit-callsnap.test.mjs`(替身實例,由送出之語句驗證)。

## R-OWNDATA-01 檢核只看自有可列舉之欄位,檢核所見即寫入之值

- `copyRows` 以同一原型另建各列而逐欄定義,自有存取器於此時恰讀一次而成資料屬性;深層複製以 lodash 之 `cloneDeepWith` 為之,位元組值以 `copyBytes` 複製(T15.3);同一列內之共用參照與循環參照照原樣,各列彼此獨立。
- 複本各層所繼承之存取器依 T15.4 遮蔽,其後之檢核與寫入皆不執行之(例外:列內巢狀物件之 `constructor` 與型別標籤,於複製時由 lodash 讀取,其拋錯者整批拒絕)。本套件所給之鍵為主鍵欄與 `copyRows.mjs` 之 `KEYS_READ`,不給 `keysRow` 與 `isForeign`。
- 不是一列之元素不複製(位元組值除外),原樣留在批次內,由 `chkRows` 或 `del` 之逐筆檢核拒絕(R-ROWSHAPE-01)。
- 列內巢狀物件之原型上之**資料屬性**,其字串仍受良構檢核(R-WF)。
- **另建物件而不失去遮蔽**:遮蔽用之屬性為不可列舉,以展開或 `Object.keys` 另建者會失去之。由列另建物件之站點全集:

| 站點 | 是否交給使用端之程式 | 處置 |
|---|---|---|
| `src/copyRows.mjs` 之 `cloneRow` | 是(其後即為各列) | 另建之後才遮蔽 |
| `src/WOrmMdb.mjs` 之 `flatRow`(列之原型非 `Object.prototype` 與 `null` 者) | 是(事件之 `data`) | 原型改為 `Object.prototype`,類別上之存取器因而不存在;該原型上之存取器以空列之複本所帶之描述子重建遮蔽 |
| `src/WOrmMdb.mjs` 之 `chkBytes` 所回傳之 `toRows` | 否,只供產生語句 | 不需;只讀資料表之欄位,且讀取前以自有屬性判定 |
| `src/queryMemory.mjs` 之 `{ ...v, [keys.wi]: i }`、`src/readRows.mjs` | 否,為資料庫之列 | 不需 |

- 本套件不執行 model 之 setter 與 hook(R-BYTES-02),故交給使用端之程式者只有事件之 `data`。
- **盤點**:`rg -n "\{ \.\.\.|Object\.(create|assign|fromEntries)\(|\b(pick|omit|cloneDeep)\(" src/`,新增之站點須列入上表;其餘命中者為指令、結果與欄位定義,不含列。
- **測試**:`test/unit-callsnap.test.mjs`(存取器於被讀取時改寫自有欄位〔日期、主鍵、文字〕者,送出之語句與檢核所見相同且被呼叫 0 次;`Object.prototype` 上之存取器對一般物件、類別實例、無原型物件之列皆被呼叫 0 次,自事件之數據讀取者為 `undefined`;原型鏈有 `Proxy` 之 `Map`、`Set`、陣列;一般物件之列之 `Symbol` 鍵隨事件送出)、`test/unit-rowshape.test.mjs`(經 `copyRows` 之遮蔽)、`test/unit-hideaccessors.test.mjs`(共用)。

## R-ROWSHAPE-01 列之形狀

- **何為一列、何為沒有資料依 T15.2**(`src/hasRows.mjs`):`Blob`、`File`、`URL` 等執行環境之物件帶有自有欄位者亦不是一列。
- **兩次判定用同一個 `isRow`**:`snapData` 決定攤平與否、`chkRows` 之整批檢核、`chkWf` 與 `del` 之逐筆檢核皆用之。存入前不另對轉換後之列判定其形狀:二進位欄之換算只改值。
- **`src/` 內以標籤判定型別之函數**(wsemi `isobj`、`iseobj`、`isarr`、`isblob`、`isfile`)不得用於使用端之值:

| 站點 | 所判之值 | 處置 |
|---|---|---|
| `src/bytes.mjs` 之 `toBinary` | 使用端之欄位值 | 用 `Array.isArray`(2027-01-01 前為 `isarr`) |
| `src/WOrmMdb.mjs` 之 `iseobj` 4 處 | model 之欄位定義 1、資料庫之列 3 | 可用 |
| `src/WOrmMdb.mjs` 1 處、`src/getCmd.mjs` 1 處、`src/jet.mjs` 1 處、`src/queryMemory.mjs` 2 處之 `isarr` | 查詢之結果、本套件自己之陣列、執行檔之結果、`cvOrmFind` 之複本與資料庫之列 | 可用 |
| `src/jet.mjs` 1 處、`src/readRows.mjs` 1 處之 `isobj` | 執行檔之結果 | 可用 |
| `isblob`、`isfile` | 0 處 | — |

- 盤點:`rg -n "\b(isobj|iseobj|isarr|isblob|isfile)\(" src/`。
- **`insert`、`insertBulk`、`save` 之批次含有不是物件之元素者整批拒絕**:先於初始化與任何寫入,訊息 `invalid data[<索引>]: must be an object`(索引最小者),`error` 事件恰一次,與 `opt.autoGenPk` 無關。`del` 維持逐筆 `ok: 0`(`invalid data[<索引>].<主鍵欄>`)。
- **沒有資料者**:`[]`、`[null]`、`['']`、`[NaN]`、`[[]]`、沒有自有可列舉欄位之單一物件、不是物件者(含單一函數、單一 `Map`)回空結果;`[{}]` 為一列未帶主鍵之資料(R-ROWFORM-01)。
- **盤點**:`rg -n "chkRows\(data\)" src/WOrmMdb.mjs` → 3 處(`insert`、`insertBulk`、`save`);`rg -n "hasRows\(rows\)" src/WOrmMdb.mjs` → 1 處(`snapData`)。
- **測試**:`test/unit-hasrows.test.mjs`(判定之直接單元測試,共用)、`test/unit-rowshape.test.mjs`(與 `copyRows`、`chkRows` 之搭配)、`test/unit-callsnap.test.mjs`、`test/unit-rowforms.test.mjs`。
