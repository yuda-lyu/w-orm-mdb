# 規則帳本:沒有可寫入形式之欄位值

## R-VALFORM 內容會遺失或走樣之值不寫入,一律拒絕(2027-01-02 立)

寫入語句只有字串、數值、布林、日期與二進位之常值.其他值只能以 `String(v)` 寫成文字:一般物件成為 `[object Object]`,陣列成為以逗號相連之文字(`[1, 2]` 於整數欄成為 `12`,於日期欄成為當年 1 月 2 日),寫入回報成功而內容已失.此類值於寫入前拒絕.

### R-VALFORM-00 單一擁有者與站點

- 判定只在 `src/valForm.mjs`:`getNoForm(v, bText)`(值之種類)、`isTextCol(attrs, c)`(欄位是否以文字存放).
- 站點 2:`src/bytes.mjs` 之 `cvRowBytes`(經 `WOrmMdb.mjs` 之 `chkBytes`,`insert`、`insertBulk`、`save` 各一處);`src/getCmd.mjs` 之 `escVal`(最後防線).
- 盤點(於套件根執行):`rg -n "getNoForm\(" src` → 3 處 = 定義 1 + 站點 2;`rg -n "^[^/]*String\(v\)" src/getCmd.mjs` → 2 處,皆在 `escVal`:數值之分支,與 `getNoForm` 之後者.
- 不適用:`del` 只讀主鍵(R-PKGIVEN);`select`、`delAll` 之條件值由系列白名單拒收物件、陣列、函數、Symbol(R-WL),不會成為沒有條件.

### R-VALFORM-01 何者沒有可寫入之形式

| 值 | 文字欄 | 數值、日期、布林、`TIME` 欄 | 訊息之種類 |
|---|---|---|---|
| 函數(含類別、自訂 `toString` 者) | 拒絕 | 拒絕 | `a function` |
| `Symbol` 與其包裝物件 | 拒絕 | 拒絕 | `a symbol` |
| 陣列(只看 `Array.isArray`:含空陣列、子類別、自訂 `toString` 者、來自他領域者) | 拒絕 | 拒絕 | `an array` |
| 沒有自己之文字寫法之物件:一般物件、無原型物件、沒有自訂 `toString` 之類別實例、只有 `toJSON` 者、`Map`、`Set`、`Promise`、`arguments` 等 | 拒絕 | 拒絕 | `an object` |
| 有自己之文字寫法之物件:`URL`、`URLSearchParams`、`RegExp`、`Error`、`Decimal`、`moment`、`dayjs`、`Temporal`、自訂 `toString` 或 `Symbol.toPrimitive` 者 | 拒絕 | 不變:以其文字交 Jet 換算,不能換算者由 Jet 拒絕 | `an object` |
| 字串、數值、`BigInt`、布林、`null`、`undefined`、`Date`,與 `String`、`Number`、`Boolean`、`BigInt` 之包裝物件 | 不變 | 不變 | — |
| 位元組值、`Blob` | 依 R-BYTES-02 | 同左 | — |

- 有自己之文字寫法:`Symbol.toPrimitive` 為函數,或 `toString` 為函數且不是 `Object.prototype.toString`.判定時不執行它們.
- 於文字欄拒絕之理由:由存入之文字看不出原為何物,且 w-orm-reladb 於 `STRING`、`TEXT` 欄亦拒絕.於其他欄照舊之理由:`Decimal` 於倍精度欄、`Temporal` 於日期欄存入者正確,讀回之值與欄型相符.
- 文字欄:model 宣告之型別不是數值、日期、布林(`getColKind`)與 `TIME` 者,含 `JSON`、`ENUM`、`UUID`;以字串所寫之型別依其名稱(含 `char`、`text`、`clob`、`memo`、`string`、`enum`、`uuid`、`guid`、`json`,或為二進位型別之名稱)判定.
- 宣告為二進位而於 Jet 不是二進位之欄依文字欄判定;確為二進位者依 R-BYTES-02(有限數字之陣列可存入,其訊息不變).
- **`JSON` 欄**:Jet 沒有此型別,實為文字欄.物件須由呼叫端自行 `JSON.stringify`,讀回為文字;不自動轉換(自動轉換須於讀回時亦轉換,而既有之文字無從分辨).
- 非資料表欄位之鍵不寫入,其值不檢核.

### R-VALFORM-02 時機、次序與訊息

- 訊息:`invalid data: <種類> can not be stored at [data[<k>].<欄>]`,固定詞彙,不含值;格式同 R-BYTES-02 之 `a Blob`、`bytes`,亦同 w-orm-reladb.
- `insert`、`insertBulk`:整批 reject,`error` 事件恰一次,不寫入任何一筆.`save`:該筆 `{ n: 1, nInserted: 0, nModified: 0, ok: 0, err }`,同批其餘筆照常;更新者原列不變.
- 於送出任何語句之前判定,不啟動執行檔.例外只有宣告為二進位之欄:須先查欄型(R-BYTES-01)才知是否為文字欄,故於查得之後、寫入之前判定.
- 同批多筆不合者取索引最小者,一列內依 model 宣告之欄位順序,與 R-BYTES 之各項同一次檢核、一併比較.已可整批拒絕者不查欄型,故宣告為二進位之欄之不合者不與之比較;`save` 已定為不可存入之筆不為其查欄型.
- 次序:`chkWf`(R-WF)→ `procPk` → 本檢核 → `chkDates`(R-DATE)→ 寫入.巢狀值內之孤立代理因此先以 R-WF 之訊息回報;日期欄之陣列於 `save` 為該筆失敗,不使整批 reject.

### R-VALFORM-03 最後防線

`escVal`(值進入 SQL 文字之唯一出口)於 `String(v)` 之前再以 `getNoForm(v)` 判定,拋 `invalid data: <種類> can not be stored`(無路徑),令日後新增之寫入路徑漏接檢核時亦不寫入走樣之文字.此處不知欄型,有自己之文字寫法之物件不由此拒收.

### 已知限制(LVF)

| 編號 | 內容 |
|---|---|
| LVF1 | 有自己之文字寫法之物件於數值、日期、布林欄照舊由 Jet 換算,可能存入非預期之值:`Decimal` 1.25 於整數欄為 `1`,於日期欄為 1899-12-30 01:25.此為刻意維持:`Decimal` 於小數欄、`Temporal` 於日期欄存入者正確,改為拒絕會使可用者失敗 |
| LVF2 | `NaN`、`Infinity`、`-Infinity` 存為 `NULL` 而不報錯(README 已載明);其包裝物件 `new Number(NaN)` 於文字欄為文字 `NaN` |
| LVF3 | 布林於文字欄為 `-1`、`0`,`Date` 於文字欄為 Jet 依系統格式所寫之文字(如 `2026/6/15 12:30:45`):內容可辨,照舊 |
| LVF4 | model 宣告與 Jet 之欄型不符者依宣告判定:宣告為數值而實為文字欄者,有自己之文字寫法之物件仍存為其文字 |
| LVF5 | 既有資料不遷移:已存成 `[object Object]` 者內容無從還原,查法見 README〈Breaking changes: objects and arrays as column values〉 |

### 測試

| 條目 | 測試檔 |
|---|---|
| R-VALFORM-01~03(純函數與替身實例:種類、文字欄之判定、未送出語句、事件、次序、二進位欄並存) | `test/unit-valform.test.mjs` |
| R-VALFORM-01、02(真 Jet:值之種類 × 8 種欄型 × 4 條寫入路徑;照舊存入者之內容;`JSON` 欄;條件值) | `test/unit-valform-jet.test.mjs` |
| 與 R-WF、R-DATE、R-OWNDATA、R-DIAG 之交界 | `test/unit-wellformed.test.mjs`、`test/unit-date-write.test.mjs`、`test/unit-callsnap.test.mjs`、`test/unit-diaglog-wire.test.mjs` |

破壞性變更見 README〈Breaking changes: objects and arrays as column values〉.
