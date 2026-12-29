# 規則帳本 — 事件之派發、呼叫當下之快照、列之形狀與複製

本檔為規則帳本 `rulebook.md` 之分檔(2026-12-29,kb1774;晚於 1.0.129)。四條與 w-orm-reladb 之 R41、R42、R44 為同一作法;`src/hasRows.mjs`、`src/copyRows.mjs` 於兩套件逐字相同,改其一須兩套件同步。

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

- `copyRows` 以同一原型另建各列而逐欄定義,自有存取器於此時恰讀一次而成資料屬性;深層複製用 wsemi `cloneData`,同一列內之共用參照與循環參照照原樣,各列彼此獨立。
- 原型鏈上之存取器(可列舉者、主鍵欄、型別標籤與轉文字或日期時所讀之鍵)於複本各層以不可列舉之資料屬性遮蔽,其後之檢核與寫入皆不執行之(例外:列內巢狀物件之 `constructor` 與型別標籤,於複製時由 lodash 讀取);原型鏈上有 `Proxy` 者無從遮蔽,複本之原型改為 `Object.prototype`。
- 列內巢狀物件之原型上之**資料屬性**,其字串仍受良構檢核(R-WF)。
- 來自他領域(vm、jest)之 `ArrayBuffer`、`SharedArrayBuffer`、`Map`、`Set`、`Date` 之結果同本領域同類之值。
- **測試**:`test/unit-callsnap.test.mjs`(存取器於被讀取時改寫自有欄位〔日期、主鍵、文字〕者,送出之語句與檢核所見相同且被呼叫 0 次;巢狀類別實例之主鍵名存取器同被遮蔽;一般物件之列之 `Symbol` 鍵隨事件送出)、`test/unit-rowshape.test.mjs`(遮蔽之直接單元測試)、`test/unit-bytes.test.mjs`。

## R-ROWSHAPE-01 列之形狀

- **是否為陣列只看 `Array.isArray`**:以 `Symbol.toStringTag` 標示為 `Array` 之物件為一列。一般物件、類別實例、無原型物件、有自有可列舉字串鍵而帶自訂標籤之物件為一列;`Map`、`Set`、`Date`、函數、位元組值等內建型別(以內部槽判定,不看標籤)與原始值不是列。
- **`insert`、`insertBulk`、`save` 之批次含有不是物件之元素者整批拒絕**:先於初始化與任何寫入,訊息 `invalid data[<索引>]: must be an object`(索引最小者),`error` 事件恰一次,與 `opt.autoGenPk` 無關。`del` 維持逐筆 `ok: 0`(`invalid data[<索引>].<主鍵欄>`)。
- **沒有資料者**:`[]`、`[null]`、`['']`、`[NaN]`、`[[]]`、沒有自有可列舉欄位之單一物件、不是物件者(含單一函數、單一 `Map`)回空結果;`[{}]` 為一列未帶主鍵之資料(R-ROWFORM-01)。
- **盤點**:`rg -n "chkRows\(data\)" src/WOrmMdb.mjs` → 3 處(`insert`、`insertBulk`、`save`);`rg -n "hasRows\(rows\)" src/WOrmMdb.mjs` → 1 處(`snapData`)。
- **測試**:`test/unit-rowshape.test.mjs`(判定之直接單元測試)、`test/unit-callsnap.test.mjs`、`test/unit-rowforms.test.mjs`。
