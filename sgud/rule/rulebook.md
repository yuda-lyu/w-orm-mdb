# 規則帳本

本檔為套件設計與開發階段之規則帳本,為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.

## 索引:哪類查哪檔(2026-10-30 分拆;節號與標題不變)

本帳本過長(分拆前 143,591 位元組),依全域設定 §14 依類型拆為 `rulebook_<類型>.md`,主檔只留本索引;各節之節號、標題與內容原樣搬移,未刪未改。程式碼、測試與文件中引用「`sgud/rule/rulebook.md` 之某條」者,依該條節號之前綴(如 `R-PK`、`R-FIND`、`R-WL`…)查下表到對應檔。新增規則寫入對應類型之檔;新類型另立 `rulebook_<類型>.md` 並於下表加列。

| 類 | 檔 | 內容 | 含之節 |
|---|---|---|---|
| 主鍵 | `sgud/rule/rulebook_pk.md` | 主鍵之命中判定(Jet 為準);主鍵「給了而非字串」即拒絕(2026-11-20 新增,第 557 項,w-orm 系列規則一);主鍵只認自有可列舉之資料屬性,繼承或自有不可列舉者視為未帶(2026-11-20 新增,第 569 項);model 之欄名與主鍵欄名只差大小寫者拒絕 | `R-PK`、`R-PKGIVEN`、`R-PKNAME`、`R-PKOWN`、`R-PKLOOSE`(寬鬆鍵之涵蓋範圍,2026-12-29 新增) |
| 條件(find) | `sgud/rule/rulebook_find.md` | select/delAll 之條件轉譯、系列條件白名單之入口檢核,及主控寫入之三則系列規格摘要 | `R-FIND`、`R-WL`、〔條件(find)之支援範圍〕、〔delAll 與 find 之頂層語意〕、〔系列條件白名單〕 |
| 日期條件 | `sgud/rule/rulebook_float.md` | 非主鍵日期條件:浮動時間(牆上時間),及條件引用非白名單欄型之欄一律拒收(`R-FLOAT-07`) | `R-FLOAT` |
| 寫入值與實例 | `sgud/rule/rulebook_data.md` | 寫入 DATE 欄之日期範圍與字串正規化、字串良構檢核、sequelize 實例生命週期、資料表名稱與 model 檔 | `R-DATE`、`R-WF`、`R-LIFE`、`R-MODELNAME` |
| 診斷輸出 | `sgud/rule/rulebook_diag.md` | 診斷輸出之單一出口與預設安全、對外錯誤值之遮罩(含遷移至 wsemi 共用模組之 `R-DIAG-13`) | `R-DIAG` |
| 外部執行檔 | `sgud/rule/rulebook_bin.md` | connMDB.exe 之存放、下載、校驗與離線(D 類制式規格摘要) | `R-BIN` |
| 讀取即拋錯之輸入 | `sgud/rule/rulebook_readable.md` | 呼叫端給的資料容器、選項、selectByPk 之 pk 讀取即拋錯者,以 wsemi 之 `chkReadable` 分辨「不可讀」與「型別不符」,不可讀者依原失敗通道以固定詞彙拒絕;存取器拋錯與複製階段之巢狀不可讀值亦轉固定詞彙、與頂層不可讀同通道(2026-11-20 新增,第 557 項,w-orm 系列規則二與全族對齊口徑 A1~A6) | `R-READABLE` |
| 連線開啟 | `sgud/rule/rulebook_open.md` | 併發開啟 mdb 時開啟階段暫態失敗(Jet 3734/3050/3045/3031/3049/3356)之有限重試,及其前提(`openFailed` 恆代表零語句已執行)、永久性失敗之回報時間(2026-11-05 新增,第 319 項;`rulebook_data.md` 之 LD4 已解) | `R-OPEN`(含 LO1~LO5) |
| 二進位欄與位元組值 | `sgud/rule/rulebook_bytes.md` | 二進位欄之判定、存入與讀回、不可存入者之拒絕、上限、舊資料(2026-12-27 新增,第 1673 項) | `R-BYTES`(含 LB1~LB7) |
| 執行檔往返、多筆寫入與對外結果 | `sgud/rule/rulebook_io.md` | 查詢結果與結果檔之完整性、整批失敗之拒絕、執行時限、中介檔、寫入遇他方鎖定之等候、多筆 `insert` 全有全無、關閉失敗、欄名路徑、`createStorage` 之種類判定、決定儲存位置之設定、網址帳密之編碼、`change` 事件之複本、錯誤訊息文字、寫入欄位之取法、`save` 之內容比較、選項之無效值 | `R-ROWS`、`R-BATCH`、`R-TIMEOUT`、`R-TEMPFILE`、`R-LOCK`、`R-INS`、`R-LIFE-05`、`R-LIFE-06`、`R-PATH`、`R-STORAGE`、`R-STOREOPT`、`R-URLCRED`、`R-EVCOPY`、`R-ERRMSG`、`R-ROWFORM`、`R-SAVESAME`、`R-OPTVAL`(含 LIO1~LIO7) |
| 沒有可寫入形式之欄位值 | `sgud/rule/rulebook_valform.md` | 物件、陣列、函數、Symbol 於寫入前拒絕,不存成走樣之文字;`JSON` 欄之處置(2027-01-02 新增) | `R-VALFORM`(含 LVF1~LVF5) |
| 事件、快照與列之形狀 | `sgud/rule/rulebook_evt.md` | 每個監聽函數皆被呼叫而其出錯不影響操作、引數於呼叫當下取快照、檢核之值即寫入之值、列之形狀與批次中不是物件之元素(2026-12-29 新增) | `R-EVSEND`、`R-CALLSNAP`、`R-OWNDATA`、`R-ROWSHAPE` |

分拆當時各檔位元組數:`rulebook_pk.md` 12,376、`rulebook_find.md` 37,198、`rulebook_float.md` 26,037、`rulebook_data.md` 33,780、`rulebook_diag.md` 29,622、`rulebook_bin.md` 5,763、本檔(索引)另計。
