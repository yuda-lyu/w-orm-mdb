# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.

較早之章節於 2026-12-26 抽出至下列各檔(只搬移,標題與內容不變;檔名之日期為所含最後一則之日期),需要時以項次或代號 Grep:

| 檔 | 內容 |
|---|---|
| `experience_20261028.md` | 2026-10-14 至 2026-10-28:探測方法;Jet 4.0 之主鍵等值與轉型;文件落差;實作期;條件轉譯移植 cvFind;系列條件白名單接線 cvOrmFind;日期範圍、主鍵範圍界限、sequelize 生命週期;run02 實作期教訓;字串良構檢核;第 87 項 B4 教訓;B4 run02–03 教訓;mdb-run01 教訓 |

## 離線缺檔訊息改結構欄位(eb1,2026-11-18)

- wsemi 1.9.64 起 `E_OFFLINE_MISSING` 訊息不帶值(V20):`unit-ensurebins` 原以訊息驗 sha256、大小、路徑之 4 案改驗 `err.missing[0]`(子行程案由子行程把 `missing` 以 JSON 交回,jet 子行程腳本原只回 `code`、`message`,須補 `missing`);`mirrorPath` 於未設鏡像為 `null`,鏡像位置另以設了鏡像之案驗.`unit-diaglog-wire` 之「快取路徑含憑證字樣經 `diag.err` 遮罩」原驗訊息內之路徑,前提(訊息含路徑)已不存在,改驗訊息不含路徑與憑證,並驗 `diag.err` 之複本仍保留 `missing` 且其 `cachePath` 之憑證字樣遮罩為 `cache-***`(實測 wsemi 之 `maskDiagErr` 複製錯誤之自有屬性並遮罩,結構欄位不洩憑證).

## 第 319 項教訓(2026-11-05,併發開啟暫態失敗與重試白名單)

- **連紅的歸因順序**:兩次連動各紅一案、案例不同,先別各自找原因——先在**最底層**(直接對 `connMDB.exe` 併發啟動、不經任何 node 依賴與重試)量失敗率:純讀、零寫入、16 並行、每輪換新複本,約 0.7~1.2% 之呼叫於首次嘗試開啟失敗。該層重現即可排除依賴升版(wsemi/w-orm-reladb/w-auto-sequelize 之 `src/` 逐檔比對亦幾乎相同),且樣本(數百至上千次呼叫)比「兩測試檔跑 10 輪」(1/10 對 0/10,不具統計意義)有力得多。**機率性失敗的前後對比用呼叫層大樣本,測試輪數只作旁證。**
- **同源的四種錯誤碼,不是兩種**:3031(無密碼之檔亦出現)、3049(`Cannot open database ''`)、3045(`Could not use ''; file already in use.`)、3356(`already opened exclusively … Try again`)全是併發開啟暫態,皆 `openFailed: true`(零語句已執行);訊息中檔名為空字串是徵象。第一次修(納入三碼)後以重試迴圈的複製探測又撈到殘留的 3356——**白名單修法要用「修後殘留失敗清單為空」的探測收尾,不能只靠讀到的兩個碼**。
- **「密碼正確卻回 3031」不矛盾**:測試用的是無密碼之 mdb、連線字串不帶密碼,仍回 3031;3031 在併發開啟下不代表密碼有誤。反之真實的錯誤密碼也回 3031,無從由碼區辨,故一併重試,代價是錯誤密碼由約 0.33 秒變約 3.4 秒才回報(LO2)。
- **字串 vs Error**:`select` 路徑經 `jet.query → runOne → Promise.reject(res.error)`,reject 的是**字串**;`save` 路徑經 `throw new Error(rWrite.error)` 是 Error。這是既有形狀,重試政策不動它(R-OPEN-02)。
- **測試鷹架**:受測的是 `src/jet.mjs` 的重試迴圈,機率性失敗無法穩定重現。作法:假執行檔(C# 5,~40 行,依腳本檔逐次回傳預寫之結果檔並記錄次數與每次輸入)+ 於 `test/temp-*/` 建一份套件根,放 `src/jet.mjs`、`src/ensureBins.mjs` 的**逐位元組複本**與指向假執行檔的清單/離線快取。不改受測碼、不加測試縫隙;變異(改 `src/jet.mjs`)時每次測試重新複製,即時生效。csc 在 git-bash 下直呼 `%windir%\Microsoft.NET\Framework\v4.0.30319\csc.exe` 即可,中文路徑無礙(從 node `spawnSync` 呼叫)。
- **`git archive` 取舊版會被 `core.autocrlf` 轉成 CRLF**:與工作樹(LF)逐行 `diff` 會顯示整檔不同;比對語意差異用 `git diff -- <路徑>`(帳本記 `i/lf w/lf`)。
- **切舊依賴比對**:`npm i --no-save` 三個套件後,`package.json`、`package-lock.json` 的 md5 不變,但 `node_modules/.package-lock.json`(npm 內部隱藏鎖)的 md5 會變;還原後以「`npm ls --depth=0` 前後相同 + 隱藏鎖與追蹤之鎖檔逐套件比版本/integrity/resolved」驗證,不要要求隱藏鎖位元組相同。

## mdb-run02 教訓(2026-10-28,移除 `withDiagConsole`,依賴 w-orm-reladb 升至 1.1.17,R-DIAG-05)

- **主控裁示的方向**:替換全域 `console.log` 對同程序其他程式有副作用,且只為相容舊依賴,故移除;改以依賴下限(`package.json` `^1.1.17`)為唯一防線。**轉傳 `logDetail`/`funLog` 不需另寫機制**:依賴 1.1.17 的 `genModelsByTabs(fd, tabs, opt, diag)` 第 4 引數(`genModelsByTabs.mjs:106`)就是本實例的 `diag`,`diag` 本身已承接 `logDetail`/`funLog`/遮罩,依賴之 `:37`、`:151`、`:154` 三處輸出皆經它。
- **用「行為」而非函數屬性判斷依賴是否接受 `diag`**:`genModelsByTabs(fd, tabs, opt = {}, diag = getDiag(...))` 的第 3 個參數帶預設值,`fn.length` 只算到第 2;改為傳一個 spy `diag` 並斷言它被呼叫、且 console 無輸出(`unit-diaglog`〈依賴w-orm-reladb之genModelsByTabs〉)。依賴契約測試放在不受 `isWindows()` 守衛的純函數檔,CI(ubuntu)亦會驗。
- **預設輸出含機器代碼是設計**:依賴 1.1.17 的預設 safe 為 `{ name, type[, errType, errCode] }`(例 `errCode: 'ENOENT'`)。run01 的測試因當時預設只有 label,把 `ENOENT`/`EINVAL` 列為「預設輸出不得出現」,對新依賴即誤判;改為禁止路徑與錯誤文字(`no such file`、`open`、檔名),放行符合 `^E[A-Z]+$` 的 `errCode`。**測試的禁止詞要從「什麼算個資」推出,不從某版本的當時輸出推出。**
- **「不替換全域 console」的測試分兩層**:①行為層——在 `console` 上以 accessor 監看對 `log` 的賦值(`trapConsoleLog`),三條管道(預設、logDetail、funLog)呼叫 `genModelsByTabs` 期間賦值數須為 0、呼叫前後與 `funLog` 內所見的 `console.log` 為同一函數;②靜態層——掃 `src/` 去除註解後無對 `console` 之賦值或 `defineProperty/assign/setPrototypeOf/set(console…)`。accessor 監看躲不過 `Object.defineProperty(console, 'log', …)`(會把監看者本身換掉),故兩層互補;變異 M04(賦值)兩層皆殺,M05(defineProperty)只有靜態層殺。
- **修前紅有兩個軸**:(a) 舊 `src` + 新依賴(`WORM_SRC_DIR` 指向 `tmp/mdb-run02/src-before`)→ 「不替換」兩案紅;(b) 新 `src` + 舊依賴(`npm i w-orm-reladb@1.1.15 --no-save` 暫換 `node_modules`,實跑後以 `npm i w-orm-reladb@1.1.17` 復原)→ 8 案紅,實測舊依賴下預設、logDetail、funLog 三管道全部直接 `console.log` 路徑與錯誤文字,`funLog` 一筆也收不到。`--no-save` 不動 `package.json`/鎖檔。
- **變異 M08 存活的處置**:`diag` 外層 `try/catch`(R-DIAG-07「任何內部拋錯皆不外洩」)在 run01 時之測試無從觸及——`emit` 內各步已各自 `try/catch`,從外部餵不出會使外層拋錯的輸入。改以「建構 `diag` 後令傳入的秘密陣列之 `Symbol.iterator` 改為拋錯」製造內部拋錯(`maskText` 走訪秘密時觸發),斷言呼叫不拋、該次無輸出、移除破壞後照常輸出。**存活變異先分「等價」與「測試觸及不到」**:判定為等價前先找得出觸發路徑嗎?找得到就補測試而不是記為等價。
- **`npm i` 的副作用須還原**(同 B4 run02 條):`package-lock.json` 自身 `version`(兩處)被同步成 `package.json` 之版本、`package.json` 檔尾換行被補上;依賴範圍與鎖定版本之變更保留。
- **移除一個機制時,連帶的測試要逐案判斷**:run01 為 `withDiagConsole` 寫的 4 案(轉交、遞迴、busy 歸零、引數形態)屬機制本身,刪;其中仍有獨立價值者改寫為直接對 `diag` 的案(funLog 內呼叫 `console.log` 只被呼叫一次且無遞迴、`diag` 在 funLog/getDetail/console 拋錯後仍照常輸出、label 於三管道皆遮罩),不為「少改」而留下依附已刪機制的測試。

## bin-mdb 教訓(2026-10-28,D 類外部執行檔制式規格,R-BIN;dspec〈外部執行檔之存放下載校驗與離線〉)

- **接手先驗 `node_modules/wsemi/src`**:主控預跑之 `npm i wsemi@1.9.27` 以 exit=1 結束(21 秒),留下殘缺的 `node_modules/wsemi`(只有 LICENSE/docs/examples,缺 `src/` 與 `package.json`);重跑 `npm i wsemi@1.9.27`(約 2 分鐘)即正常。`npm i` 另把 `package.json` 末尾補了換行、`package-lock.json` 之 version 欄由 1.0.41 同步為 1.0.43(皆非本輪意圖,無害)。
- **舊 `getFdExe` 依 cwd 找 exe**(`path.resolve()` 之 `./src/` 或 `./node_modules/w-orm-mdb/src/`):從他處 cwd 執行必失敗(HEAD 副本自 repo 根執行得 `can not find folder for connMDB`,自副本內執行才過)。新版 `pkgRoot` 由 `import.meta.url` 推得,不依賴 cwd;`unit-ensurebins` 之 jet 整合案以他處 cwd(`os.tmpdir()`)執行,舊設計不可能通過。
- **UMD**:rollup 把 `import.meta.url` 轉為 `pathToFileURL(__filename)`,`dist/` 之上一層即套件根。驗證法:`rollupFiles` 之 `fdTar` 指到 `./tmp/…`(不動追蹤中的 `dist/`),模擬 `<根>/dist/*.umd.js` + `bin/manifest.json` + `bin-cache/`,於他處 cwd `require` 後跑 `ensureBins()` 與 `insert`/`select`。`os`、`url`、`crypto`、`stream`、`stream/promises`、`child_process` 被 rollup 視為外部相依(警告 guessing 名稱),Node 下可用,不需改 `gDistRollup.mjs`。
- **匯出形狀**:以靜態屬性 `WOrmMdb.ensureBins` 匯出(`import wo from 'w-orm-mdb'; wo.ensureBins()`),不加 named export——w-package-tools 建置期檢查單一 default 匯出,named + default 之 UMD 會變成 `exports.default`,破壞 `require` 使用者。
- **中介檔位置**:原本寫在 exe 旁(`src/`),exe 移入內容定址快取後不宜混放(快取可能共用或唯讀),改 `os.tmpdir()`。Windows 的 `os.tmpdir()` 讀 `TEMP`,測試以 `TEMP`/`TMP` 指向測試資料夾(驗用畢即刪)與不存在之資料夾(驗位置:應 `ENOENT`)。**位置要用[放哪裡才會失敗]驗證,不能只看事後殘留**:變異 MU6(中介檔寫快取夾)不被[快取內只有 exe]殺死(中介檔用畢即刪),是靠[TEMP 指向不存在資料夾仍成功]殺死。
- **測試供檔**:`test/tools/binEnv.mjs`(由 `unit-setup.mjs` 與 `tools/srcDir.mjs` 載入)把 `bin/connMDB.exe` 依清單 sha256 播種到預設快取 `bin-cache/<sha256>/`,並設 `W_BIN_OFFLINE=1`(測試絕不連網;`bin/` 與清單不一致時離線明確失敗)。專案 `CLAUDE.md` 稱 `unit-setup.mjs`[載入無副作用]已過時。`W_BIN_OFFLINE` 設在父行程後會被子行程繼承,以子行程驗環境變數之測試須自行先刪三個 `W_BIN_*` 再設(`envOf`)。
- **斷言錯誤格式**:`E_OFFLINE_MISSING` 之 `err.missing[0]` 有 `name/sha256/size/cachePath/mirrorPath`,訊息含完整路徑,可直接斷言(`unit-ensurebins` › T6)。
- **每次 `runOnce` 呼叫 ensureBins 之成本**(`tmp` 內 bench,Windows,快取命中已校驗者):約 0.8 ms/次(500 次循序與併發皆然),首次(含雜湊 11776 位元組)約 7 ms;對照一次 `jet.query`(含 exe 冷啟)約 238 ms,不到 0.4%。故不另做行程內路徑記憶(記憶會繞過 D4 的檔案識別比對)。
- **變異**:10 個(`.npmignore` 三行、清單 sha256/commit、中介檔位置、pkgRoot 依 cwd、不匯出、吞錯、忽略環境變數鏡像)殺死 10、存活 0,基準 17 案綠。變異腳本以記憶體內原文還原並比對還原後內容。
- **範例腳本前後相同**:`g-js`、`g-json`、`g-js-encryption`、`g-js-concurrency` 於 HEAD 副本(`git archive HEAD` 解到 `./tmp/`,須自副本內執行)與現況之輸出(隨機 id 正規化後)逐行相同。範例會覆寫根目錄 `worm.mdb`:執行前複製備份、事後以 `cp` 還原,`git status` 無變。
- **未做**:真實 GitHub 網址之下載(測試不得連外網;網址形狀由本機伺服器之路徑斷言涵蓋:`/<repo>/<commit>/bin/connMDB.exe`)。發布前建議在連網機器實跑一次 `WOrmMdb.ensureBins()`(提交 3ca537c 已推上 GitHub)。

## mig-mdb 教訓(2026-10-30,第 161 項第 3 波:改用 wsemi 共用診斷模組,R-DIAG-13)

- **外來值分流不能靠「在進入點包」**:呼叫端數據之 getter/toString/Proxy 陷阱在 snap、flatRow 之延後存取器、chkWf、procPk、chkDates、getCmd 之 escVal 等多處被呼叫,逐一包會漏;改為整批 catch 一律 `outErr`(預設 `diag.err`,fail-closed),本套件之固定詞彙以**來源登記**放行(w-orm-reladb `src/ownErr.mjs` 之 WeakSet;cvOrmFind 以 `markOwnErr`)。字串型之固定詞彙無法進 WeakSet,以值比對(`si.err` 身分、`ERR_NOT_ARR`、`ERR_NO_RES`);以值比對安全,因外來字串若恰等於固定訊息,其內容即固定訊息本身。
- **`new Error` 之用途以原始碼盤點鎖定**:`src` 之 `new Error(…)` 只許 Jet 文字(`*.error`)與建構期拋錯,本套件訊息一律 `ownErr`;日後新增固定詞彙之拋錯而忘了登記,`unit-diaglog` 即紅(否則該訊息在密碼恰為其子字串時被切碎)。
- **造出含憑證之 Jet 錯誤文字**:Jet 之「找不到資料表」訊息回顯表名,以「model 存在、資料表不存在、表名含密碼字樣」得真 Jet 之外來錯誤(七函數與逐筆 err 全覆蓋);另以控制組(同表名、密碼不同)證明回顯確實發生,免得遮罩案在輸入本就無憑證時空過。表名含帳號字樣者驗「單獨帳號不遮」(殺 `diag.copy` 錯置之變異)。
- **快照前之[無資料]判定**:只有原型 getter 之類別實例,cloneDeep 後無自有可列舉鍵 → `iseobj` 為 false → insert 等直接回 `{ n: 0 }`,getter 不會被讀;造「主鍵 getter 拋錯」之列須另帶一個自有欄位。
- **wsemi 以最後一個 `@` 分帳密與主機,本套件以第一個**:`mdb://u:p@ss@tail` 之 `tail` 被 wsemi 視為主機而不列秘密(LDG9);Jet 只收到 `u:p`,故不在本套件繞道加秘密,以測試記錄行為。整串 url 為秘密時,其遮罩為單一 `***`(與 `mdbUrl` 樣式之區間合併),期望值寫 `close failed ***` 而非 `mdb://***`。
- **測試鎖排隊長時,把探測與全部驗證併入已在佇列中之同一指令**:quiet-run 於取得鎖後才讀腳本,佇列中之 `probe1.mjs` 改為「探測後 spawn run-all」(受影響 4 檔 → 修前紅 → 變異 → 範例前後 → 全套),一次取鎖完成;變異之各檔以一次 `mocha --parallel` 並行、依 json 之 `file` 歸屬失敗,縮短鎖內時間。受影響測試有紅時自動略過變異(基準不可靠)。
- **project CLAUDE.md 之 README 範圍**:不許另立新節,破壞性變更寫入既有〈Breaking changes: diagnostic output〉之末段(與 reladb 另立新節不同)。
- **變異之「只被原始碼盤點殺死」要追到行為案**:run2 之 39 個全殺,但 M06(del 整批 catch)、M19(save 寫入階段之逐筆 err)只由 `unit-diaglog` 之盤點殺死——沒有行為案以外來憑證觸及。補案法:del/save 之 openFailed 以「資料庫檔不存在、檔名含密碼字樣」(Jet 訊息回顯路徑);save 寫入失敗以「model 另宣告資料表沒有之欄、欄名含密碼字樣」(Jet 回 unknown field name)。補後以 `MIG_MUTS=M06,M19` 只重跑二案。
- **純函數之期望值也要預算**:`new Date(10, 0, 1)` 為 1910 年(0–99 年映射 1900 起),造本地年 10 須 `setFullYear(10)`;此錯令第一次取鎖之全套 1 failing 並使變異被守門略過,多排一次鎖。
- **時程**:測試鎖排隊三次共約 128 分鐘(81 + 39 + 7),鎖內實跑約 37 分鐘(12 + 22 + 3;探測約 10 秒、受影響 4 檔約 70 秒、全套約 8 分、修前紅約 1.5 分、變異 39 個約 12 分〔每個約 10 秒,含 wo 者約 70 秒〕、範例約 30 秒)。

## mig-mdb2 教訓(2026-10-30,主控裁定:LDG10 選 B〔maskDialect 白名單〕、帳本分拆)

- **「看似 scheme 之秘密」的回顯策略要全站一致**:`maskDiagUrl` 只保留宣告之 scheme(R13),而 `maskDialect` 原以識別字樣式放行,同一個訊息 `dialect[…] is not mdb, opt.url[…]` 兩處不一致(`myPasswordXYZ://h` 在 dialect 處回顯)。改法不是加更多樣式,而是**白名單 + 輸出白名單之字面值**:比對用 `toLowerCase()` 後與白名單相等,回顯的是白名單陣列中的元素,故輸出恆不含輸入任何字元(連大小寫都不洩漏),變異 M09/M10 分別守「大小寫不敏感」與「回顯小寫形」。
- **白名單之來源要實查**:`mdb` 為本套件,其餘五名取 `w-orm-reladb/src/WOrmReladb.mjs` 之 `DIALECTS`(`['mssql','sqlite','mysql','mariadb','postgres']`);近似名(`postgresql`、`mdb2`、`sqlite3`)不放行。無 `://` 者即使整串恰為方言名也 `***`(可能就是密碼);只看第一個 `://`。
- **Unicode 摺疊之測試**:`'ſqlite'`(長 s)經 NFKC 會變 `sqlite`、Kelvin 符號 `K` 經 `toLowerCase` 為 `k`;測試固定這兩個輸入為 `***`,變異「比對前 NFKC」須被殺。純 `toLowerCase` 不摺疊長 s,故現行碼安全。
- **帳本分拆**:用 Write 寫的一次性腳本(`tmp/mig-mdb2/splitRulebook.mjs`)依 `## ` 標題切節、按類型分組輸出,回驗各節文字逐字存在於新檔、位元組守恆(各節總和 + 檔頭 = 原稿);分拆前後用 `checkRefs.mjs` 蒐集 repo 內所有 `R-` 起首之節號引用並對帳本標題解析,未定義集合不變(只有 `unit-instance-lifecycle` 內三個測試自有編號,屬分拆前即有)。索引與經驗文字不要寫看似節號之佔位字樣(會被引用核對當成未定義的節)。引用路徑仍寫 `sgud/rule/rulebook.md`,由主檔索引以節號前綴導到各檔,不改各檔註解。
- **wire 案處置表紅燈時以失敗訊息之差集為準**(orm233,2026-11-01,wsemi 1.9.36: 派工說新增 A11,實際差集為 A11、C14、U22 三案,語料 wire 案共 23): 三案皆歸 `WIRE_NA`.本套件 A07 為適用(使用端以 `genDiagFunLog` 之 `funLog` 接管,測試內 import 它),但 A11 仍不適用——A07 驗的是 `getDiag` 見 `noDetail` 之 `funLog` 不呼叫 `getDetail`(本套件的站點與 `getDiag` 實例決定結果),A11 驗的是轉接器自身對 safe 頂層鍵之白名單過濾,全在 `genDiagFunLog.mjs` 內,本套件不傳也不讀 `opt.safeKeys`,`SAFE_KEYS` 為不匯出之區域常數.判定時追 import 與宣告(`getDiagSecrets` 用 `urls`/`username`/`password`/`paths` 分別宣告,非 `conns`;`getDiag` 無 `codes`、`types`),不只 Grep `src` 有無字樣.
- **分組以單檔 ≤ 約 37 KB 為度**:條件類(R-FIND、R-WL 與三則系列規格摘要)若與 R-FLOAT 同檔為 62 KB,故 R-FLOAT 另成 `rulebook_float.md`;各檔大小見 `rulebook.md` 索引。

## omd569 教訓(2026-11-20,第 569 項:主鍵只認自有可列舉之資料屬性)

- **「攤平」會洗白來源**:`snap` 內之 `flatRow` 把繼承而來之可列舉屬性與原型 getter 以 `defineProperty` 定義為自有資料屬性(R-WF-04 為令檢核與使用之值為同一固定值),繼承之主鍵因此在進入各入口之前即成為「自有」而被判為已帶;修在 `chkWf`/`procPk`/`del` 各處都太晚(來源已洗白),必須在攤平當下、取值之後、定義之前依**複製後之複本**之描述子判定(`cloneDeep` 保留原型、只複製自有可列舉屬性,故複本之自有可列舉性即呼叫端給的列之自有可列舉性)。四個入口經同一個 `snap`,一處修正四處受惠,但每個入口仍須各有接線案(逐入口變異 `D_*`)。
- **順序是規格**:先取值(既有路徑,每個名稱只讀一次;存取器拋錯者照 R-WF-04 延後)、值為未帶即短路、值為「給了」才查描述子。把順序顛倒(先查描述子、非自有者不讀值直接定為未帶)會使繼承 getter 之讀取次數由 1 變 0、並使「拋錯之繼承 getter」由 reject 變成成功寫入;`unownPk` 若先讀 `r[opt.pk]` 再查自有,會對「取值拋錯而定義為重新拋出之存取器」之主鍵誤讀而改變失敗通道(變異 M02、M07)。
- **本庫之補值不需 `setPk`**:w-orm-lowdb 之列保留原型,補值須 `defineProperty`(原型之主鍵欄為 frozen 或只有 getter 時賦值拋 `TypeError`);本庫各列於 `snap` 後皆為攤平之純物件,遮蔽時於複本定義自有可寫之 `undefined`,其後 `procPk` 之賦值落在自有屬性上,不碰原型。需要 `defineProperty` 之處是「遮蔽」(原型為唯讀時賦值會拋),只在 `Object.prototype` 上之唯讀汙染可觸發,見下。
- **`Object.prototype` 被定義 `id` 時整個呼叫都不可靠**:匯入 model(sequelize)即失敗(`can not import model`),修前修後皆然;唯讀之汙染更會令 Node 內部對新物件賦值 `id`(計時器)而崩潰行程。測試法:汙染形狀以**污染前即初始化之 `option.instance`**(`await w.init()`)呼叫,唯讀之汙染只在呼叫之同步段存在(`snap` 於呼叫當下同步完成複製、攤平與遮蔽)隨即還原。首跑時整個呼叫期間汙染使 32 案以 `rej: undefined` 假紅,診斷腳本逐步縮小才定位到匯入 model。
- **舊測試之前提被規則改變時須改寫而非遷就**:`unit-wellformed` 有 5 案以「繼承之主鍵存取器(原型上之 `id` getter、類別 getter、共用原型之 `id`)」驗呼叫當下攤平與 TOCTOU,其前提(繼承主鍵為有效主鍵)被本規則推翻;改寫為「繼承者視為未帶(讀一次、補新主鍵、`del` 不刪同值列)」並另補「自有存取器/自有主鍵」之同意旨案(讀一次並固定、改動呼叫端原物件不影響)。
- **探針與測試合一**:全矩陣(入口 × 形狀 × 有無同值列 × autoGenPk)約 330 格,每格 3 次 exe 往返,機器 CPU 85% 時每格 5~7 秒;獨立探針與新測試重複同一矩陣不划算。改以環境變數 `PKOWN_TRACE=<檔>` 令測試逐格把觀察附記為 jsonl(先於斷言),修前跑一次、修後跑一次即得修前/修後表,探針只留讀取次數一支。

## rwom 教訓(2026-12-04,第 846 項:曆法判定改用 wsemi)

- **行為保持之改寫以窮舉對拍為主證據**:自寫 `chkFields` 與 wsemi `isday`/`istime` 對本套件可達之輸入無任何差異,故沒有「修前紅」,新測試於修前版同樣全綠;改以記憶體內新舊 `normDates` 逐筆對拍(年 0000~9999 × 月 00~13 × 日 00~33 兩形式、時分秒 00~99、含偏移、隨機擾動共約 1,052 萬筆,9 個時區子行程)證明,並以 3 個植入缺陷版驗對拍工具會回報差異。
- **含 `Z`/偏移分支之秒欄由 V8 解析器重覆把關**:該分支「秒欄固定 00」之變異存活且為等價(秒 ≥ 60 時 `new Date(ISO)` 本即 Invalid Date,由 `inJetDate` 拒收;5,680,000 筆對拍 0 差)。曆法判定在此分支實際承擔的是 V8 不拒而進位者(日溢位如 02-30、`24:00:00`),測試須含此兩類才有鑑別力。
- **`istime`/`isday` 之打包代價**:兩者判定已不經 dayjs,但仍呼叫 wsemi `_dayjs.assertDayjs`(為保留舊失敗形式),使 UMD 內嵌 dayjs(`dist` 由 275,477 增為 284,689 位元組);`getMonthLastDay` 不經 dayjs。
- **乾淨目錄驗打包檔之執行檔**:預設快取為 `<套件根>/bin-cache/<sha256>/<name>`,把 repo 之 `bin-cache` 複製到解開之套件根即可離線實跑;`W_BIN_CACHE` 指定之資料夾布局另含套件名一層,直接指向 repo 之 `bin-cache` 會 `E_OFFLINE_MISSING`。

## mb1553 教訓(2026-12-26,第 1553 項第二輪:他方鎖定、同批變體、加密檔帳密)

- **全套之耗時依整機負載可差近十倍,須先估再排**:先前閒時 8~19 分鐘;經測試閘時每次至多 2 個工作行程,整機 CPU 80~100% 下跑 95 分鐘只完成 61/63 檔。`unit-wf1`~`unit-wf6` 每檔約 395 案,滿載時每檔 17~30 分鐘且排在最後,故全套須於時限前至少 2.5 小時起跑,或先跑全套再做逐條改回與變異檢查。
- **把多筆寫入改為一個交易,會使他行程開始遇到 3218**:逐筆寫入時每筆只持鎖極短,Jet 自己等一下就過;改為交易後鎖持有到提交為止(14,000 筆約 17 秒),他行程之單筆寫入於 Jet 自行等待約 2~5 秒後得 3218。改變一條寫入路徑之交易範圍時,須以「他行程同時做其餘每一種寫入」實跑,只測自己那條看不到。
- **3218 之句子確未生效**:單筆與多列之 `DELETE` 皆為整句未生效,交易者整批回滾(真 Jet 實測),故可重做;逾時、結果檔讀不到則不明,不得重做。讀取不受他方交易影響。
- **等候之上限以時間計、不以次數計**:每次嘗試本身已含 Jet 之 2~5 秒等待,以次數計之上限實際多久無從說明。一次操作內之多次往返須共用同一個計時,否則 `save` 兩回合各等滿一次。
- **同批變體之排除**:逐一找出一對即重跑者,啟動次數隨變體數線性增加(20 個 45 次)。改以寬鬆鍵(NFKC、小寫、平片假名合一)把可能相等者圈在同組,一次啟動內由 Jet 逐對回答,次數固定為 8。寬鬆鍵只縮小詢問範圍;它漏掉者(如 `æ`/`ae`、增補平面字元)仍由逐筆排除接手,不影響正確性。
- **主鍵不一定是字串**:正規化後,整數與浮點主鍵欄之值為數字。新寫之 `kLoose` 直接呼叫字串方法,數字主鍵於「再試之交易內查得該主鍵」時會以 `v.normalize is not a function` 拒絕;全部既有案例與審查腳本皆為字串主鍵,測不出來,由自審讀碼發現。新增處理主鍵值之函數,須同時以數字主鍵測。
- **常值與常值之 `=`,與欄位和常值之 `=`,Jet 之判定相同**(實測 diff 0),故同批判定不必先寫入暫存表。
- **Jet 密碼經連線字串會被改寫而不報錯**:`;` 結尾被截去,首尾空白(含 Tab、U+00A0、U+3000)被去除,建檔與開檔同受影響,故自己開得了自己建之檔,往返測試看不出;須以「不同之帳密不得開啟同一檔」對照才會現形。不同者被視為相同,是比開不了更嚴重之結果。
- **「開得了」須以指令執行成功判定,不以 `openFailed` 為 false 判定**:連線字串不合規格時(密碼以引號結尾,或含一般控制字元)執行檔回 `openFailed: false` 而指令仍失敗。探測與新測試皆以 `!openFailed` 判定,把「建得出而永遠開不了」誤判為可用,並據以寫入 README;由另一既有案例(建檔後實際建表與寫入)轉紅才發現。改了判定之測試須先見其對已知失敗者轉紅。
- **執行檔整批失敗時 `results` 為空陣列**:逐筆讀 `results[k]` 之路徑會把它當成每一筆各自失敗,而蓋掉真正原因。判定須先看「`ok` 不為真且沒有逐筆結果」。
- **同一支測試要能指向他份 `src`**:以環境變數指定來源夾,改前改後同一批案例各跑一次即得前後表;他份 `src` 之上一層須有 `bin/manifest.json` 與 `bin-cache/`。改前版沒有之新模組(如本輪之 `runLocked.mjs`)於匯入即失敗,該檔之「改回轉紅」須以變異規格證明,不以改前版證明。
- **假時鐘會記到不屬於被測物之計時器**:以替換 `setTimeout` 計等候次數時,sequelize 之 `setTimeout(0)` 亦被計入;只計大於 0 者,或直接替換等候函數。


## mdb3 教訓(2026-12-26,第 1553 項第三輪:結果檔形狀、同批同鍵之先後、同一物件之複製)

- **結果檔之形狀判定須由真執行檔逐種情形產出後才訂**:憑推論會寫成「失敗者必有失敗之一筆」,而實測有兩種例外:指令缺 `type` 時頂層失敗、`results` 為 1 筆且該筆 `ok:true`;請求檔讀不到時 `results` 為空陣列。大交易回滾時 `results` 少於指令數(9000 筆中 8852 筆)。照推論寫會把這些合法之失敗回報換成固定詞彙,蓋掉真正原因。
- **只重做未生效者,會使同批同鍵之先後顛倒**:較前者遇 3218 留待重做,其後之同鍵者已成功,重做後舊值蓋過新值而各筆皆回成功。把同鍵者分到不同回合會使每批多啟動數次;改為「其後尚有同鍵者之指令以 `stopOnError` 送出」,一次啟動內即可保序,沒有同鍵者之指令內容與啟動次數完全不變。
- **等候期間他方插入同鍵**:較前者(插入)撞鍵須改走更新時,其後之同鍵者(原判為插入或更新)若照送即先寫入。「確定失敗」與「須重新預讀」要分開判定,後者之同鍵後續一併留到下一回合。
- **整批 `cloneDeep` 保留批內之共用參照**:`[row, row]` 之複本兩列為同一物件,就地補主鍵時第二列得到第一列之主鍵。逐列各自複製即可;但 `cloneDeep` 對頂層之函數、`Error` 與不可複製之標籤回空物件,對陣列內者則原樣回參照,故逐列複製須包一層陣列才維持原處置,且交回呼叫端參照者不得就地寫入。
- **比較用之欄位與寫入用之欄位須取自同一函數**:`save` 之「內容相同」原自行組欄,含值為 `undefined` 者,而 `UPDATE` 排除之,於是判為不同、送出沒有變更之 `UPDATE`、`nModified` 為 1。改由 `getSets` 一處產出。
- **以「此刻讀得到值」為條件之遮蔽,擋不住排隊期間之改動**:`useStable` 為 true 時實際執行晚於呼叫,呼叫後才污染 `Object.prototype` 者不在條件內。改為沒有自有主鍵者一律遮蔽。此類案例在 `useStable` 為 false 時改前即綠,只跑一種模式會誤以為沒有問題。
- **`size` 為 0 之早退若排在讀選項之前,選項之錯誤只在有資料時才出現**:使用端以空批試跑時得成功,換成真資料才拒絕。四個寫入函數一律先讀完全部選項。
- **Jet 之欄名比對與字串值之 `=` 相同,不只不分大小寫**:`[ID]`、`[ＩＤ]`(全形)、`[id ]`(尾端空白)之 `UPDATE … SET` 皆改到 `id` 欄,同表亦不能並存 `id` 與 `ＩＤ`(實測)。本套件目前只擋大小寫(見 `rulebook_pk.md` R-PKNAME-01)。
- **改了複製方式,靠共用參照構成之既有案例會失去前提**:`unit-wellformed` 有一案以第一列之 `toString` 改動第二列之主鍵,驗「主鍵已定為唯讀」。逐列各自複製後第一列碰不到第二列,該案由拒絕變成正常寫入。不可只把期望值改成現況:另以「`toString` 改動自身主鍵」之案讓唯讀防線仍被測到,原形狀則改驗不互相影響。
- **逐檔各取一次測試閘,忙碌時每次等 5 分鐘**:28 個檔加 22 組改回即 50 次等候。改為一次取得後依序跑全部檔,逐檔之通過、失敗、略過數由自訂 reporter 於執行中寫出。

## om1673 教訓(2026-12-27,第 1673 項:二進位欄存取位元組值)

- **Jet 不替呼叫端擋下存錯欄位之位元組**:`0x6100` 寫入 `TEXT`、`MEMO` 時靜默成為文字 `a`,數值、日期、是否欄才報 3464。只依 model 之宣告決定是否送 `0x…`,宣告錯誤者即靜默存錯,故須另查 Jet 之實際欄型。
- **查欄型用文字常值聯集,不用二進位常值**:`… WHERE 1 = 0 UNION ALL SELECT 'a' …` 之結果欄型由該欄決定,二進位欄輸出 `YQA=`,其餘仍為 `a`;以 `0x6100` 聯集者全部欄型皆成為二進位。`VarType`、`TypeName` 對二進位與文字皆回 `String`。聯集之第二段須有來源資料表,以恆有一列之 `Count(*)` 供給。
- **長度 0 之二進位常值是 `''`**:`0x` 為語法錯誤(3075)。
- **單一語句之長度上限以二分法實測**:單欄 1,556,444 位元組可而多 1 即報 3360,兩欄合計相同,可見限制在整句而非單欄。分段附加(`&`)於前段為奇數長度時結果錯誤,只測偶數長度看不出來。
- **逐格各起一次執行檔之測試很慢**:每次啟動約 0.2～0.4 秒,拒絕類 200 多格逐格各 5 次往返共 4 分鐘;改為 `save` 全部案例同批、`insert` 類只驗回傳而於最後核對一次資料表,降為 20 秒,斷言未減少。
- **改寫呼叫端之位元組以驗「呼叫當下之值」時,只可改寫所指之範圍**:小型 `Buffer` 共用同一塊記憶體池,整塊改寫會破壞同一行程其他資料;案例間共用底層記憶體者(同一 `SharedArrayBuffer` 之子範圍)須每案重新產生。
- **只測 `src` 驗不出 `dist` 之複製缺陷**(主控驗收時發現):lodash 之 `cloneDeep` 於打包後可見 `exports` 與 `module`,改以 `buffer.slice()` 複製 `Buffer`,與來源共用記憶體,呼叫後改寫來源即改到待寫入之值。首版以 `slice` 補複製者對 `Buffer` 無效,而對長度 0 之 `SharedArrayBuffer` 拋錯,使有效之值被回報為不可讀。改為自行複製所指之範圍,並於子行程造出打包後之條件來測。
- **`cloneDeep` 對型別陣列逐元素走訪**:1 MB 約 0.3 秒並產生約 90 MB 之暫時記憶體,且不複製 `SharedArrayBuffer`、`BigInt64Array`、`BigUint64Array`、`Float16Array`。

## oc1681 教訓(2026-12-27,第 1681 項:決定儲存位置之設定)

- **「給了而無效即用預設」會寫錯檔而沒有訊息**:設成空字串之環境變數使 `opt.storage` 落到工作目錄之 `./worm.mdb`。同一問題也在收位置引數之函數上:`genModelsByTabs('', tabs)`、`genModelsByTabs(5, tabs)` 皆寫出 `./models`。只核對建構之選項會漏掉後者,須列出全部公開入口逐一核對。
- **同一名稱於 Node 與 Jet 之結果不同**:`k.`、`k `(結尾空白)、`k. ` 由 Jet 建檔皆成為 `k`,資料夾名之結尾空白則保留(`d /x.mdb` 建於 `d `);`genModelsByTabs` 對以點或空白結尾之資料夾名則建不出而回報。名稱規則須以實際開檔者實測,不可自另一套件之後端推論。
- **觀察實際採用之位置不必起執行檔**:把執行檔快取指到不存在之夾並禁止連網,`createStorage` 於取得執行檔時即止,攔下 `fs.lstatSync` 之第一個路徑即為所採用之檔案;數百案於數秒內完成,且不限 Windows。
- **以標準輸出回傳 JSON 之子行程,受測函數之診斷輸出會混入**:`genModelsByTabs` 預設印出 `generate file:`,使整份結果無法解析;於建構時給 `funLog` 即可。
- **改匯入他套件之同名函數前,全表比對兩者**:`toBuffer` 與本套件之 `toBinary` 於有效之值相同,於無效之值 36 種不同(存成錯值或拋 `TypeError`);只比有效之值會以為可直接替換。
- **判定函數有不同時,須以該判定之兩種後果各實測一次**:`isBinCol` 對 `TEXT DEFAULT 'image'` 由是改為否,只以文字欄實測時結果相同;欄位於 Jet 為二進位者,位元組值由可存變為拒絕。

## kb1774 教訓(2026-12-29,事件派發、快照、列之形狀、主鍵之寬鬆鍵)

- **「後一筆與預讀值相同即不寫入」須以資料庫內之主鍵認列**:同批兩筆以不同寫法指向同一列(`'a'`、`'a😀'`)時,以所給之寫法比對會當成兩列,後一筆把值改回預讀值者被判為無改動,留下前一筆。預讀所得之列已有其主鍵值,取之即可,不必窮舉 Jet 視為相同之寫法。
- **Jet 視為相同之寫法須逐字問 Jet**:忽略之字元於基本平面有 19,180 個,遠多於由 Unicode 性質推想者;另有依前一字而定之長音與疊字符號,無法以逐字對照涵蓋。JSDoc 所寫之啟動次數上限應附量測,不涵蓋者隨筆數成長。
- **連線字串以分號分隔各項而無從跳脫**:路徑含分號者開不了,相對路徑則取決於工作目錄,故須於解析成絕對路徑後才檢核。
- **系統字碼頁以外之字元會換成近似字而不報錯**:字碼頁 950 之系統上,路徑中之 `é` 建成 `e`。
- **內建容器(`Map`、`Set`)之標籤可偽造**:以內部槽(`util.types`)判定,不看 `Symbol.toStringTag`。
- **放寬接受範圍時,先搜釘住舊行為之測試與規則**:原型為陷阱拋錯之 `Proxy` 之列由整批拒絕改為照常處置,`unit-readable` 即有 22 案轉紅;以改動之敘述所用之名稱(而非被改之檔名)搜尋才找得到。
- **lodash `cloneDeep` 於複製巢狀物件時讀取其 `constructor` 與 `Symbol.toStringTag`**:原型上為存取器者會被執行。
